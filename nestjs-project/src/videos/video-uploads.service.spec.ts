import { Queue } from 'bullmq';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  UnsupportedVideoFormatException,
  VideoFileTooLargeException,
  VideoNotFoundException,
  VideoUploadInvalidStateException,
  VideoUploadNotOwnedException,
  VideoUploadPartInvalidException,
} from './exceptions';
import { VideoUploadsService } from './video-uploads.service';
import { VideoStatus } from './video-status.enum';
import {
  DEFAULT_JOB_ATTEMPTS,
  DEFAULT_JOB_BACKOFF_DELAY_MS,
  PROCESS_VIDEO_JOB,
  type ProcessVideoJobPayload,
  S3_MAX_PARTS,
} from './videos.constants';

const TEN_GIB = 10 * 1024 * 1024 * 1024;
const TEN_MIB = 10 * 1024 * 1024;

describe('VideoUploadsService (unit)', () => {
  let service: VideoUploadsService;
  let videoRepo: jest.Mocked<Repository<Video>>;
  let channelsService: jest.Mocked<Pick<ChannelsService, 'findByUserId'>>;
  let storageService: jest.Mocked<
    Pick<
      StorageService,
      | 'createMultipartUpload'
      | 'abortMultipartUpload'
      | 'getPresignedPartUrl'
      | 'listUploadedParts'
      | 'completeMultipartUpload'
      | 'headObject'
      | 'deleteObject'
    >
  >;
  let queue: jest.Mocked<Pick<Queue, 'add'>>;
  let mockManager: {
    query: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };
  let dataSource: { transaction: jest.Mock };

  beforeEach(() => {
    videoRepo = {
      findOne: jest.fn(),
      save: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<Repository<Video>>;

    channelsService = {
      findByUserId: jest.fn(),
    };

    storageService = {
      createMultipartUpload: jest.fn(),
      abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
      getPresignedPartUrl: jest.fn(),
      listUploadedParts: jest.fn(),
      completeMultipartUpload: jest.fn(),
      headObject: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
    };

    queue = {
      add: jest.fn().mockResolvedValue({ id: 'job-1' }),
    };

    mockManager = {
      query: jest.fn().mockResolvedValue(undefined),
      create: jest.fn(
        (_entity: unknown, data: Record<string, unknown>) => data,
      ),
      save: jest.fn((_entity: unknown, data: Record<string, unknown>) =>
        Promise.resolve({
          ...data,
          created_at: new Date(),
          updated_at: new Date(),
        }),
      ),
    };

    dataSource = {
      transaction: jest.fn((cb: (m: typeof mockManager) => Promise<unknown>) =>
        cb(mockManager),
      ),
    };

    service = new VideoUploadsService(
      videoRepo,
      dataSource as unknown as DataSource,
      channelsService as unknown as ChannelsService,
      storageService as unknown as StorageService,
      queue as unknown as Queue<ProcessVideoJobPayload>,
      {
        endpoint: 'http://minio:9000',
        publicEndpoint: 'http://minio:9000',
        region: 'us-east-1',
        accessKeyId: 'k',
        secretAccessKey: 's',
        bucket: 'streamtube-videos',
        presignedUrlExpiresIn: 3600,
        maxFileSizeBytes: TEN_GIB,
        multipartPartSizeBytes: TEN_MIB,
      },
    );
  });

  describe('calculatePartLayout', () => {
    it('uses single part for files smaller than default part size', () => {
      expect(service.calculatePartLayout(1024 * 1024)).toEqual({
        partSize: TEN_MIB,
        totalParts: 1,
      });
    });

    it('uses 10 MiB parts for 500 MiB and 10 GiB uploads', () => {
      expect(service.calculatePartLayout(500 * 1024 * 1024)).toEqual({
        partSize: TEN_MIB,
        totalParts: 50,
      });
      expect(service.calculatePartLayout(TEN_GIB)).toEqual({
        partSize: TEN_MIB,
        totalParts: 1024,
      });
    });

    it('scales part size upward when default size would exceed S3_MAX_PARTS', () => {
      const layout = service.calculatePartLayout(TEN_GIB * 20);
      expect(layout.totalParts).toBeLessThanOrEqual(S3_MAX_PARTS);
      expect(layout.partSize).toBeGreaterThan(TEN_MIB);
    });
  });

  describe('initiateUpload', () => {
    it('rejects files larger than 10 GiB', async () => {
      await expect(
        service.initiateUpload('user-1', {
          title: 'Too Big',
          filename: 'big.mp4',
          content_type: 'video/mp4',
          file_size: TEN_GIB + 1,
        }),
      ).rejects.toThrow(VideoFileTooLargeException);
    });

    it('rejects unsupported MIME types', async () => {
      await expect(
        service.initiateUpload('user-1', {
          title: 'Bad Format',
          filename: 'doc.pdf',
          content_type: 'application/pdf',
          file_size: 1024,
        }),
      ).rejects.toThrow(UnsupportedVideoFormatException);
    });

    it('creates draft video and returns multipart metadata', async () => {
      channelsService.findByUserId.mockResolvedValue({ id: 'ch-1' } as Channel);
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'up-123',
      });

      const res = await service.initiateUpload('user-1', {
        title: '  My Demo  ',
        filename: 'demo.mp4',
        content_type: 'video/mp4',
        file_size: 25 * 1024 * 1024,
      });

      expect(res.status).toBe(VideoStatus.DRAFT);
      expect(res.title).toBe('My Demo');
      expect(res.short_code).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(res.upload_id).toBe('up-123');
      expect(res.total_parts).toBe(3);
      expect(res.part_size).toBe(TEN_MIB);
    });

    it('retries short_code unique violation using SAVEPOINT', async () => {
      channelsService.findByUserId.mockResolvedValue({ id: 'ch-1' } as Channel);
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'up-retry',
      });

      const pgUniqueError = new QueryFailedError(
        'INSERT',
        [],
        new Error('dup'),
      );
      Object.assign(pgUniqueError, {
        code: '23505',
        detail: 'Key (short_code)=(abc) already exists.',
      });

      mockManager.save
        .mockRejectedValueOnce(pgUniqueError)
        .mockImplementationOnce(
          (_entity: unknown, data: Record<string, unknown>) =>
            Promise.resolve({
              ...data,
              created_at: new Date(),
              updated_at: new Date(),
            }),
        );

      const res = await service.initiateUpload('user-1', {
        title: 'Retry Test',
        filename: 'demo.mp4',
        content_type: 'video/mp4',
        file_size: 1024,
      });

      expect(res.upload_id).toBe('up-retry');
      expect(mockManager.query).toHaveBeenCalledWith(
        'ROLLBACK TO SAVEPOINT sp_video_draft_0',
      );
      expect(mockManager.query).toHaveBeenCalledWith(
        'RELEASE SAVEPOINT sp_video_draft_1',
      );
    });

    it('aborts orphaned S3 multipart upload when DB persistence fails', async () => {
      channelsService.findByUserId.mockResolvedValue({ id: 'ch-1' } as Channel);
      storageService.createMultipartUpload.mockResolvedValue({
        uploadId: 'up-orphan',
      });
      mockManager.save.mockRejectedValueOnce(new Error('db down'));

      await expect(
        service.initiateUpload('user-1', {
          title: 'Fail Persist',
          filename: 'demo.mp4',
          content_type: 'video/mp4',
          file_size: 1024,
        }),
      ).rejects.toThrow('db down');

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.stringMatching(/^videos\/.+\/original\.mp4$/),
        'up-orphan',
      );
    });
  });

  describe('ownership & state guards', () => {
    it('throws VideoNotFoundException for unknown video', async () => {
      videoRepo.findOne.mockResolvedValue(null);

      await expect(service.getUploadStatus('user-1', 'vid-1')).rejects.toThrow(
        VideoNotFoundException,
      );
    });

    it('throws VideoUploadNotOwnedException for non-owner', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        upload_id: 'up-1',
        channel: { user_id: 'other-user' },
      } as Video);

      await expect(
        service.getPartUploadUrls('user-1', 'vid-1', [1]),
      ).rejects.toThrow(VideoUploadNotOwnedException);
    });

    it('throws VideoUploadInvalidStateException when video is not draft', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.READY,
        upload_id: null,
        channel: { user_id: 'user-1' },
      } as Video);

      await expect(
        service.getPartUploadUrls('user-1', 'vid-1', [1]),
      ).rejects.toThrow(VideoUploadInvalidStateException);
    });

    it('rejects out-of-range part numbers', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        upload_id: 'up-1',
        file_size: String(5 * 1024 * 1024),
        channel: { user_id: 'user-1' },
      } as Video);

      await expect(
        service.getPartUploadUrls('user-1', 'vid-1', [2]),
      ).rejects.toThrow(VideoUploadPartInvalidException);
    });
  });

  describe('completeUpload & abortUpload', () => {
    it('completes multipart upload, marks processing, and enqueues BullMQ job', async () => {
      const video = {
        id: 'vid-1',
        short_code: 'abcDEF12345',
        status: VideoStatus.DRAFT,
        storage_key: 'videos/vid-1/original.mp4',
        upload_id: 'up-1',
        mime_type: 'video/mp4',
        file_size: '1000',
        channel: { user_id: 'user-1' },
      } as Video;

      videoRepo.findOne.mockResolvedValue(video);
      storageService.completeMultipartUpload.mockResolvedValue({ etag: '"e"' });
      storageService.headObject.mockResolvedValue({ contentLength: 2048 });
      const saveSpy = jest
        .spyOn(videoRepo, 'save')
        .mockImplementation((v) => Promise.resolve(v as Video));

      const res = await service.completeUpload('user-1', 'vid-1', {
        parts: [{ part_number: 1, etag: '"e1"' }],
      });

      expect(res).toEqual({
        video_id: 'vid-1',
        short_code: 'abcDEF12345',
        status: VideoStatus.PROCESSING,
        file_size: 2048,
      });
      expect(video.upload_id).toBeNull();
      expect(saveSpy).toHaveBeenCalledWith(video);
      expect(queue.add).toHaveBeenCalledWith(
        PROCESS_VIDEO_JOB,
        {
          videoId: 'vid-1',
          storageKey: 'videos/vid-1/original.mp4',
          mimeType: 'video/mp4',
        },
        {
          jobId: 'process-vid-1',
          attempts: DEFAULT_JOB_ATTEMPTS,
          backoff: {
            type: 'exponential',
            delay: DEFAULT_JOB_BACKOFF_DELAY_MS,
          },
          removeOnComplete: { count: 100 },
          removeOnFail: { count: 500 },
        },
      );
    });

    it('aborts multipart upload and removes draft row', async () => {
      videoRepo.findOne.mockResolvedValue({
        id: 'vid-1',
        status: VideoStatus.DRAFT,
        storage_key: 'videos/vid-1/original.mp4',
        upload_id: 'up-1',
        channel: { user_id: 'user-1' },
      } as Video);

      await service.abortUpload('user-1', 'vid-1');

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/vid-1/original.mp4',
        'up-1',
      );
      expect(videoRepo.delete.mock.calls).toEqual([[{ id: 'vid-1' }]]);
    });
  });
});
