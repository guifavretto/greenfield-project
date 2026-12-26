import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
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
import { Video } from './entities/video.entity';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration - DB + MinIO)', () => {
  let dataSource: DataSource;
  let moduleRef: TestingModule;
  let storageService: StorageService;
  let videosService: VideosService;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;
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
        StorageModule,
      ],
    }).compile();

    storageService = moduleRef.get(StorageService);
    await storageService.ensureBucket();
    videosService = new VideosService(videoRepo, storageService);
  });

  afterEach(async () => {
    while (createdKeys.length > 0) {
      const key = createdKeys.pop()!;
      await storageService.deleteObject(key).catch(() => undefined);
    }
  });

  afterAll(async () => {
    await moduleRef.close();
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  it('streams byte ranges, downloads full file, and returns thumbnail from MinIO', async () => {
    const content = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    const thumb = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const videoKey = `videos/vs-int-${Date.now()}/original.mp4`;
    const thumbKey = `thumbnails/vs-int-${Date.now()}/thumb.jpg`;
    await storageService.putObject(videoKey, content, 'video/mp4');
    await storageService.putObject(thumbKey, thumb, 'image/jpeg');
    createdKeys.push(videoKey, thumbKey);

    const user = await userRepo.save(
      userRepo.create({
        email: 'vs_int@example.com',
        password: 'hashed',
        is_confirmed: true,
      }),
    );
    const channel = await channelRepo.save(
      channelRepo.create({
        name: 'vs_int',
        nickname: 'vs_int',
        user_id: user.id,
      }),
    );
    await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        title: 'Stream Integration',
        short_code: 'STRM1234567',
        status: VideoStatus.READY,
        storage_key: videoKey,
        thumbnail_key: thumbKey,
        original_filename: 'stream.mp4',
        mime_type: 'video/mp4',
        file_size: String(content.length),
        duration: 10,
        processed_at: new Date(),
      }),
    );

    const info = await videosService.getPublicVideoByShortCode('STRM1234567');
    expect(info.channel.nickname).toBe('vs_int');

    const partial = await videosService.prepareStream(
      'STRM1234567',
      'bytes=10-19',
    );
    expect(partial.statusCode).toBe(206);
    const partialChunks: Buffer[] = [];
    for await (const c of partial.stream) {
      partialChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
    }
    expect(Buffer.concat(partialChunks).toString()).toBe('ABCDEFGHIJ');

    const dl = await videosService.prepareDownload('STRM1234567');
    expect(dl.headers['Content-Disposition']).toContain('attachment;');
    const dlChunks: Buffer[] = [];
    for await (const c of dl.stream) {
      dlChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
    }
    expect(Buffer.concat(dlChunks)).toEqual(content);

    const th = await videosService.prepareThumbnail('STRM1234567');
    expect(th.headers['Content-Type']).toBe('image/jpeg');
    const thChunks: Buffer[] = [];
    for await (const c of th.stream) {
      thChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array));
    }
    expect(Buffer.concat(thChunks)).toEqual(thumb);
  });
});
