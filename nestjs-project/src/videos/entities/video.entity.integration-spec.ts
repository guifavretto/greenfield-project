import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { VideoStatus } from '../video-status.enum';
import { Video } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepo: Repository<User>;
  let channelRepo: Repository<Channel>;
  let videoRepo: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepo = dataSource.getRepository(User);
    channelRepo = dataSource.getRepository(Channel);
    videoRepo = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function createChannel(suffix: string): Promise<Channel> {
    const user = await userRepo.save(
      userRepo.create({
        email: `vid_ent_${suffix}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepo.save(
      channelRepo.create({
        name: `channel_${suffix}`,
        nickname: `channel_${suffix}`,
        user_id: user.id,
      }),
    );
  }

  it('persists defaults, 10 GiB bigint file_size, and jsonb metadata', async () => {
    const channel = await createChannel('1');
    const saved = await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        title: 'Large Upload',
        short_code: 'AbCdEf12345',
        storage_key: 'videos/test/original.mp4',
        original_filename: 'large.mp4',
        mime_type: 'video/mp4',
        file_size: '10737418240',
      }),
    );

    expect(saved.status).toBe(VideoStatus.DRAFT);
    expect(saved.file_size).toBe('10737418240');
    expect(saved.thumbnail_key).toBeNull();
    expect(saved.duration).toBeNull();
    expect(saved.metadata).toBeNull();

    saved.metadata = {
      width: 1920,
      height: 1080,
      codec: 'h264',
      audio_codec: 'aac',
      bitrate: 5000000,
      fps: 30,
      format: 'mp4',
    };
    saved.duration = 123.45;
    saved.status = VideoStatus.READY;
    await videoRepo.save(saved);

    const reloaded = await videoRepo.findOneByOrFail({ id: saved.id });
    expect(reloaded.metadata?.width).toBe(1920);
    expect(reloaded.duration).toBe(123.45);
    expect(reloaded.status).toBe(VideoStatus.READY);
  });

  it('enforces unique constraint on short_code', async () => {
    const channel = await createChannel('2');
    const base = {
      channel_id: channel.id,
      title: 'Video',
      short_code: 'UNIQUE_CODE',
      storage_key: 'videos/a/original.mp4',
      original_filename: 'a.mp4',
      mime_type: 'video/mp4',
      file_size: '1024',
    };

    await videoRepo.save(videoRepo.create(base));
    await expect(
      videoRepo.save(
        videoRepo.create({ ...base, storage_key: 'videos/b/original.mp4' }),
      ),
    ).rejects.toThrow();
  });

  it('cascades deletion when owning channel is removed', async () => {
    const channel = await createChannel('3');
    const saved = await videoRepo.save(
      videoRepo.create({
        channel_id: channel.id,
        title: 'Cascade Me',
        short_code: 'CASCADE1234',
        storage_key: 'videos/c/original.mp4',
        original_filename: 'c.mp4',
        mime_type: 'video/mp4',
        file_size: '2048',
      }),
    );

    await channelRepo.delete({ id: channel.id });
    const found = await videoRepo.findOneBy({ id: saved.id });
    expect(found).toBeNull();
  });
});
