import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video } from './../videos/entities/video.entity';
import { MediaProcessorService } from './../videos/media-processor.service';
import { VideoStatus } from './../videos/video-status.enum';
import { type ProcessVideoJobPayload } from './../videos/videos.constants';
import { VideoProcessingProcessor } from './video-processing.processor';

const execFileAsync = promisify(execFile);
const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessingProcessor (integration - DB + MinIO + FFmpeg)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let storageService: StorageService;
  let processor: VideoProcessingProcessor;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;
  let validVideoBuffer: Buffer;
  const sampleVideoPath = join(tmpdir(), `streamtube-worker-${Date.now()}.mp4`);
  const createdKeys: string[] = [];
  let logSpies: jest.SpyInstance[] = [];

  beforeAll(async () => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    ];
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoPath,
    ]);
    validVideoBuffer = await readFile(sampleVideoPath);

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
        StorageModule,
      ],
    }).compile();

    storageService = moduleRef.get(StorageService);
    await storageService.ensureBucket();
    processor = new VideoProcessingProcessor(
      videoRepo,
      storageService,
      new MediaProcessorService(),
    );
  });

  afterEach(async () => {
    while (createdKeys.length > 0) {
      const key = createdKeys.pop()!;
      await storageService.deleteObject(key).catch(() => undefined);
    }
  });

  afterAll(async () => {
    for (const spy of logSpies) {
      spy.mockRestore();
    }
    await rm(sampleVideoPath, { force: true });
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function seedProcessingVideo(
    suffix: string,
    body: Buffer,
  ): Promise<Video> {
    const user = await userRepo.save(
      userRepo.create({
        email: `worker_int_${suffix}@example.com`,
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    const channel = await channelRepo.save(
      channelRepo.create({
        name: `wch_${suffix}`,
        nickname: `wch_${suffix}`,
        user_id: user.id,
      }),
    );
    const storageKey = `videos/worker-test-${suffix}-${Date.now()}/original.mp4`;
    await storageService.putObject(storageKey, body, 'video/mp4');
    createdKeys.push(storageKey);

    return videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        title: `Worker Video ${suffix}`,
        short_code: `WRK_${suffix}12345`.slice(0, 11),
        status: VideoStatus.PROCESSING,
        storage_key: storageKey,
        original_filename: 'sample.mp4',
        mime_type: 'video/mp4',
        file_size: String(body.length),
      }),
    );
  }

  it('extracts metadata, uploads JPEG thumbnail to MinIO, and marks video ready', async () => {
    const video = await seedProcessingVideo('1', validVideoBuffer);
    const job = {
      id: `process-${video.id}`,
      data: {
        videoId: video.id,
        storageKey: video.storage_key,
        mimeType: video.mime_type,
      },
      opts: { attempts: 3 },
      attemptsMade: 1,
    } as Job<ProcessVideoJobPayload>;

    await processor.process(job);

    const updated = await videoRepo.findOneByOrFail({ id: video.id });
    expect(updated.status).toBe(VideoStatus.READY);
    expect(updated.duration).toBeGreaterThan(1.5);
    expect(updated.metadata?.width).toBe(320);
    expect(updated.metadata?.height).toBe(240);
    expect(updated.thumbnail_key).toBe(`thumbnails/${video.id}/thumb.jpg`);
    expect(updated.processed_at).toBeInstanceOf(Date);
    createdKeys.push(updated.thumbnail_key!);

    const thumbObj = await storageService.getObjectStream(
      updated.thumbnail_key!,
    );
    const chunks: Buffer[] = [];
    for await (const chunk of thumbObj.stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
      );
    }
    const thumbBuf = Buffer.concat(chunks);
    expect(thumbBuf[0]).toBe(0xff);
    expect(thumbBuf[1]).toBe(0xd8);
  });

  it('throws UnrecoverableError and marks corrupt video as failed', async () => {
    const video = await seedProcessingVideo(
      '2',
      Buffer.from('corrupt-non-video-bytes'),
    );
    const job = {
      id: `process-${video.id}`,
      data: {
        videoId: video.id,
        storageKey: video.storage_key,
        mimeType: video.mime_type,
      },
      opts: { attempts: 3 },
      attemptsMade: 1,
    } as Job<ProcessVideoJobPayload>;

    let caught: Error | undefined;
    try {
      await processor.process(job);
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).toBeInstanceOf(UnrecoverableError);
    await processor.onFailed(job, caught!);

    const updated = await videoRepo.findOneByOrFail({ id: video.id });
    expect(updated.status).toBe(VideoStatus.FAILED);
    expect(updated.processing_error).toBeTruthy();
  });
});
