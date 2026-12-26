import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video } from '../videos/entities/video.entity';
import {
  InvalidMediaError,
  MediaProcessorService,
} from '../videos/media-processor.service';
import { VideoStatus } from '../videos/video-status.enum';
import {
  type ProcessVideoJobPayload,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/videos.constants';

const MAX_ERROR_MESSAGE_LENGTH = 1000;

@Processor(VIDEO_PROCESSING_QUEUE, {
  concurrency: Number(process.env.WORKER_CONCURRENCY || 2),
})
export class VideoProcessingProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessingProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly mediaProcessorService: MediaProcessorService,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobPayload>): Promise<void> {
    const { videoId } = job.data;
    this.logger.log(`Processing video job ${job.id} (videoId=${videoId})`);

    const video = await this.videoRepository.findOne({
      where: { id: videoId },
    });

    if (!video) {
      this.logger.warn(`Video ${videoId} not found — skipping job ${job.id}`);
      return;
    }

    if (video.status === VideoStatus.READY) {
      this.logger.log(
        `Video ${videoId} is already ready — skipping job ${job.id}`,
      );
      return;
    }

    try {
      const inputUrl = await this.storageService.getInternalPresignedGetUrl(
        video.storage_key,
        3600,
      );

      const { duration, metadata } =
        await this.mediaProcessorService.extractMetadata(inputUrl);

      const thumbnailBuffer =
        await this.mediaProcessorService.generateThumbnail(
          inputUrl,
          duration,
          video.id,
        );

      const thumbnailKey = `thumbnails/${video.id}/thumb.jpg`;
      await this.storageService.putObject(
        thumbnailKey,
        thumbnailBuffer,
        'image/jpeg',
      );

      video.duration = duration;
      video.metadata = metadata;
      video.thumbnail_key = thumbnailKey;
      video.status = VideoStatus.READY;
      video.processed_at = new Date();
      video.processing_error = null;
      await this.videoRepository.save(video);

      this.logger.log(
        `Video ${videoId} processed successfully (duration=${duration}s, ${metadata.width}x${metadata.height})`,
      );
    } catch (error) {
      if (error instanceof InvalidMediaError) {
        throw new UnrecoverableError(error.message);
      }
      throw error;
    }
  }

  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobPayload> | undefined,
    err: Error,
  ): Promise<void> {
    if (!job) {
      return;
    }

    const maxAttempts = job.opts.attempts ?? 1;
    const isTerminal =
      err instanceof UnrecoverableError || job.attemptsMade >= maxAttempts;

    if (!isTerminal) {
      this.logger.warn(
        `Video job ${job.id} attempt ${job.attemptsMade}/${maxAttempts} failed (will retry): ${err.message}`,
      );
      return;
    }

    this.logger.error(
      `Video job ${job.id} permanently failed for videoId=${job.data.videoId}: ${err.message}`,
    );

    await this.videoRepository.update(
      { id: job.data.videoId },
      {
        status: VideoStatus.FAILED,
        processing_error: err.message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
      },
    );
  }
}
