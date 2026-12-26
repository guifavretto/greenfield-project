import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './entities/video.entity';
import { VideoUploadsService } from './video-uploads.service';
import { VideoStatus } from './video-status.enum';
import {
  PROCESS_VIDEO_JOB,
  type ProcessVideoJobPayload,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoUploadsService (integration - DB + MinIO + Redis)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let uploadsService: VideoUploadsService;
  let storageService: StorageService;
  let videoQueue: Queue<ProcessVideoJobPayload>;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;
  const queuePrefix = `test-uploads-${Date.now()}`;
  const createdKeys: string[] = [];

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepo = dataSource.getRepository(User);
    channelRepo = dataSource.getRepository(Channel);
    videoRepo = dataSource.getRepository(Video);

    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig],
        }),
        BullModule.forRoot({
          connection: {
            host: process.env.REDIS_HOST || 'redis',
            port: Number(process.env.REDIS_PORT || 6379),
          },
          prefix: queuePrefix,
        }),
        BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
        StorageModule,
      ],
    }).compile();

    storageService = moduleRef.get(StorageService);
    await storageService.ensureBucket();
    videoQueue = moduleRef.get<Queue<ProcessVideoJobPayload>>(
      getQueueToken(VIDEO_PROCESSING_QUEUE),
    );

    const channelsService = new ChannelsService(dataSource);
    const cfg = moduleRef.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    );
    uploadsService = new VideoUploadsService(
      videoRepo,
      dataSource,
      channelsService,
      storageService,
      videoQueue,
      cfg,
    );
  });

  afterEach(async () => {
    await videoQueue.obliterate({ force: true }).catch(() => undefined);
    while (createdKeys.length > 0) {
      const key = createdKeys.pop()!;
      await storageService.deleteObject(key).catch(() => undefined);
    }
  });

  afterAll(async () => {
    await videoQueue.close();
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createOwner(suffix: string): Promise<User> {
    const user = await userRepo.save(
      userRepo.create({
        email: `uploader_${suffix}@example.com`,
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    await channelRepo.save(
      channelRepo.create({
        name: `ch_${suffix}`,
        nickname: `ch_${suffix}`,
        user_id: user.id,
      }),
    );
    return user;
  }

  it('initiates draft, uploads part directly to MinIO, lists parts, completes, and enqueues BullMQ job', async () => {
    const owner = await createOwner('1');
    const payload = Buffer.from('integration-video-payload-bytes');

    const init = await uploadsService.initiateUpload(owner.id, {
      title: 'Real Multipart Video',
      filename: 'clip.mp4',
      content_type: 'video/mp4',
      file_size: payload.length,
    });
    expect(init.status).toBe(VideoStatus.DRAFT);
    expect(init.short_code).toMatch(/^[A-Za-z0-9_-]{11}$/);

    const draft = await videoRepo.findOneByOrFail({ id: init.video_id });
    createdKeys.push(draft.storage_key);

    const signed = await uploadsService.getPartUploadUrls(
      owner.id,
      init.video_id,
      [1],
    );
    const putRes = await fetch(signed.parts[0].url, {
      method: 'PUT',
      body: payload,
    });
    expect(putRes.ok).toBe(true);
    const etag = putRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const listed = await uploadsService.listUploadedParts(
      owner.id,
      init.video_id,
    );
    expect(listed.uploaded_parts).toHaveLength(1);
    expect(listed.uploaded_parts[0].part_number).toBe(1);
    expect(listed.uploaded_parts[0].size).toBe(payload.length);

    const completed = await uploadsService.completeUpload(
      owner.id,
      init.video_id,
      { parts: [{ part_number: 1, etag: etag! }] },
    );
    expect(completed.status).toBe(VideoStatus.PROCESSING);
    expect(completed.file_size).toBe(payload.length);

    const updated = await videoRepo.findOneByOrFail({ id: init.video_id });
    expect(updated.status).toBe(VideoStatus.PROCESSING);
    expect(updated.upload_id).toBeNull();

    const waitingJobs = await videoQueue.getJobs(['waiting']);
    expect(waitingJobs).toHaveLength(1);
    expect(waitingJobs[0].name).toBe(PROCESS_VIDEO_JOB);
    expect(waitingJobs[0].data).toEqual({
      videoId: init.video_id,
      storageKey: draft.storage_key,
      mimeType: 'video/mp4',
    });
  });

  it('aborts draft upload in MinIO and removes the DB row', async () => {
    const owner = await createOwner('2');
    const init = await uploadsService.initiateUpload(owner.id, {
      title: 'Abort Me',
      filename: 'abort.mp4',
      content_type: 'video/mp4',
      file_size: 1024,
    });

    await uploadsService.abortUpload(owner.id, init.video_id);
    const found = await videoRepo.findOneBy({ id: init.video_id });
    expect(found).toBeNull();
  });
});
