import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import {
  InvalidMediaError,
  MediaProcessorService,
} from '../videos/media-processor.service';
import { VideoStatus } from '../videos/video-status.enum';
import { ProcessVideoJobPayload } from '../videos/videos.constants';
import { VideoProcessingProcessor } from './video-processing.processor';

function createJob(
  overrides: Partial<Job<ProcessVideoJobPayload>> = {},
): Job<ProcessVideoJobPayload> {
  return {
    id: 'process-vid-1',
    data: {
      videoId: 'vid-1',
      storageKey: 'videos/vid-1/original.mp4',
      mimeType: 'video/mp4',
    },
    opts: { attempts: 3 },
    attemptsMade: 1,
    ...overrides,
  } as Job<ProcessVideoJobPayload>;
}

describe('VideoProcessingProcessor (unit)', () => {
  let processor: VideoProcessingProcessor;
  let videoRepo: jest.Mocked<Repository<Video>>;
  let storageService: jest.Mocked<
    Pick<StorageService, 'getInternalPresignedGetUrl' | 'putObject'>
  >;
  let mediaProcessor: jest.Mocked<
    Pick<MediaProcessorService, 'extractMetadata' | 'generateThumbnail'>
  >;
  let logSpies: jest.SpyInstance[] = [];

  beforeAll(() => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    ];
  });

  afterAll(() => {
    for (const spy of logSpies) {
      spy.mockRestore();
    }
  });

  beforeEach(() => {
    videoRepo = {
      findOne: jest.fn(),
      save: jest.fn((v: Video) => Promise.resolve(v)),
      update: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<Repository<Video>>;

    storageService = {
      getInternalPresignedGetUrl: jest
        .fn()
        .mockResolvedValue('http://minio:9000/signed'),
      putObject: jest.fn().mockResolvedValue(undefined),
    };

    mediaProcessor = {
      extractMetadata: jest.fn().mockResolvedValue({
        duration: 12.5,
        metadata: {
          width: 1280,
          height: 720,
          codec: 'h264',
          audio_codec: 'aac',
          bitrate: 2000000,
          fps: 30,
          format: 'mp4',
        },
      }),
      generateThumbnail: jest
        .fn()
        .mockResolvedValue(Buffer.from([0xff, 0xd8, 0xff, 0xe0])),
    };

    processor = new VideoProcessingProcessor(
      videoRepo,
      storageService as unknown as StorageService,
      mediaProcessor as unknown as MediaProcessorService,
    );
  });

  it('processes video, uploads thumbnail, and marks ready', async () => {
    const video = {
      id: 'vid-1',
      storage_key: 'videos/vid-1/original.mp4',
      status: VideoStatus.PROCESSING,
    } as Video;
    videoRepo.findOne.mockResolvedValue(video);

    await processor.process(createJob());

    expect(storageService.putObject).toHaveBeenCalledWith(
      'thumbnails/vid-1/thumb.jpg',
      expect.any(Buffer),
      'image/jpeg',
    );
    expect(video.status).toBe(VideoStatus.READY);
    expect(video.duration).toBe(12.5);
    expect(video.thumbnail_key).toBe('thumbnails/vid-1/thumb.jpg');
    expect(video.processed_at).toBeInstanceOf(Date);
    expect(video.processing_error).toBeNull();
    expect(videoRepo.save.mock.calls).toEqual([[video]]);
  });

  it('skips processing idempotently when video is missing or already ready', async () => {
    videoRepo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'vid-1',
      status: VideoStatus.READY,
    } as Video);

    await processor.process(createJob());
    await processor.process(createJob());

    expect(mediaProcessor.extractMetadata).not.toHaveBeenCalled();
    expect(storageService.putObject).not.toHaveBeenCalled();
  });

  it('wraps InvalidMediaError as UnrecoverableError', async () => {
    videoRepo.findOne.mockResolvedValue({
      id: 'vid-1',
      storage_key: 'videos/vid-1/original.mp4',
      status: VideoStatus.PROCESSING,
    } as Video);
    mediaProcessor.extractMetadata.mockRejectedValueOnce(
      new InvalidMediaError('No video stream'),
    );

    await expect(processor.process(createJob())).rejects.toThrow(
      UnrecoverableError,
    );
  });

  it('does not mark failed before max attempts for transient errors', async () => {
    await processor.onFailed(
      createJob({ attemptsMade: 1, opts: { attempts: 3 } }),
      new Error('temporary timeout'),
    );

    expect(videoRepo.update.mock.calls).toHaveLength(0);
  });

  it('marks failed immediately on UnrecoverableError or final attempt', async () => {
    await processor.onFailed(
      createJob({ attemptsMade: 1, opts: { attempts: 3 } }),
      new UnrecoverableError('corrupt file'),
    );
    expect(videoRepo.update.mock.calls).toEqual([
      [
        { id: 'vid-1' },
        { status: VideoStatus.FAILED, processing_error: 'corrupt file' },
      ],
    ]);

    videoRepo.update.mockClear();

    await processor.onFailed(
      createJob({ attemptsMade: 3, opts: { attempts: 3 } }),
      new Error('exhausted retries'),
    );
    expect(videoRepo.update.mock.calls).toEqual([
      [
        { id: 'vid-1' },
        { status: VideoStatus.FAILED, processing_error: 'exhausted retries' },
      ],
    ]);
  });
});
