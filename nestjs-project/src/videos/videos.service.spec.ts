import { Readable } from 'node:stream';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotReadyException,
  VideoRangeNotSatisfiableException,
} from './exceptions';
import { VideoStatus } from './video-status.enum';
import { VideosService } from './videos.service';

describe('VideosService (unit)', () => {
  let service: VideosService;
  let videoRepo: jest.Mocked<Repository<Video>>;
  let storageService: jest.Mocked<Pick<StorageService, 'getObjectStream'>>;

  const readyVideo = {
    id: 'vid-1',
    short_code: 'abcDEF12345',
    title: 'Demo',
    status: VideoStatus.READY,
    storage_key: 'videos/vid-1/original.mp4',
    thumbnail_key: 'thumbnails/vid-1/thumb.jpg',
    original_filename: '../my "video"\n.mp4',
    mime_type: 'video/mp4',
    file_size: '1000',
    duration: 42.5,
    metadata: {
      width: 1280,
      height: 720,
      codec: 'h264',
      audio_codec: 'aac',
      bitrate: 1000000,
      fps: 30,
      format: 'mp4',
    },
    created_at: new Date(),
    processed_at: new Date(),
    channel: { id: 'ch-1', name: 'john', nickname: 'john' },
  } as Video;

  beforeEach(() => {
    videoRepo = {
      findOne: jest.fn(),
    } as unknown as jest.Mocked<Repository<Video>>;
    storageService = {
      getObjectStream: jest.fn().mockResolvedValue({
        stream: Readable.from(['bytes']),
        contentLength: 5,
      }),
    };
    service = new VideosService(
      videoRepo,
      storageService as unknown as StorageService,
    );
  });

  it('throws VideoNotFoundException when shortCode is missing', async () => {
    videoRepo.findOne.mockResolvedValue(null);
    await expect(service.getPublicVideoByShortCode('missing')).rejects.toThrow(
      VideoNotFoundException,
    );
  });

  it('throws VideoNotReadyException when video is not ready', async () => {
    videoRepo.findOne.mockResolvedValue({
      ...readyVideo,
      status: VideoStatus.PROCESSING,
    } as Video);
    await expect(service.prepareStream('abcDEF12345')).rejects.toThrow(
      VideoNotReadyException,
    );
  });

  it('returns public video details with media URLs', async () => {
    videoRepo.findOne.mockResolvedValue(readyVideo);
    const res = await service.getPublicVideoByShortCode('abcDEF12345');

    expect(res.url).toBe('/videos/abcDEF12345');
    expect(res.stream_url).toBe('/videos/abcDEF12345/stream');
    expect(res.download_url).toBe('/videos/abcDEF12345/download');
    expect(res.thumbnail_url).toBe('/videos/abcDEF12345/thumbnail');
    expect(res.file_size).toBe(1000);
  });

  it('prepares 206 partial content stream for valid Range header', async () => {
    videoRepo.findOne.mockResolvedValue(readyVideo);
    const res = await service.prepareStream('abcDEF12345', 'bytes=0-99');

    expect(res.statusCode).toBe(206);
    expect(res.headers['Content-Range']).toBe('bytes 0-99/1000');
    expect(res.headers['Content-Length']).toBe('100');
    expect(res.headers['Accept-Ranges']).toBe('bytes');
    expect(storageService.getObjectStream).toHaveBeenCalledWith(
      'videos/vid-1/original.mp4',
      'bytes=0-99',
    );
  });

  it('throws VideoRangeNotSatisfiableException for invalid Range header', async () => {
    videoRepo.findOne.mockResolvedValue(readyVideo);
    await expect(
      service.prepareStream('abcDEF12345', 'bytes=5000-'),
    ).rejects.toThrow(VideoRangeNotSatisfiableException);
  });

  it('sanitizes download filename header', async () => {
    videoRepo.findOne.mockResolvedValue(readyVideo);
    const res = await service.prepareDownload('abcDEF12345');

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Disposition']).toBe(
      'attachment; filename="my _video__.mp4"',
    );
  });

  it('prepares thumbnail stream with image/jpeg content type', async () => {
    videoRepo.findOne.mockResolvedValue(readyVideo);
    const res = await service.prepareThumbnail('abcDEF12345');

    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('image/jpeg');
  });
});
