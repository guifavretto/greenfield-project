import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { DataSource, QueryFailedError, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import {
  CompleteUploadResponseDto,
  InitiateUploadResponseDto,
  ListUploadedPartsResponseDto,
  SignPartUrlsResponseDto,
  UploadStatusResponseDto,
} from './dto/upload-response.dto';
import { Video } from './entities/video.entity';
import {
  UnsupportedVideoFormatException,
  VideoFileTooLargeException,
  VideoNotFoundException,
  VideoUploadInvalidStateException,
  VideoUploadNotOwnedException,
  VideoUploadPartInvalidException,
} from './exceptions';
import { generateShortCode } from './utils/short-code.util';
import { VideoStatus } from './video-status.enum';
import {
  ALLOWED_VIDEO_MIME_TYPES,
  type AllowedVideoMimeType,
  DEFAULT_JOB_ATTEMPTS,
  DEFAULT_JOB_BACKOFF_DELAY_MS,
  MIME_TO_EXTENSION,
  PROCESS_VIDEO_JOB,
  type ProcessVideoJobPayload,
  S3_MAX_PARTS,
  S3_MIN_PART_SIZE_BYTES,
  VIDEO_PROCESSING_QUEUE,
} from './videos.constants';

const PG_UNIQUE_VIOLATION = '23505';
const MAX_SHORT_CODE_RETRIES = 5;

function isShortCodeUniqueViolation(error: unknown): boolean {
  if (!(error instanceof QueryFailedError)) {
    return false;
  }
  const pgErr = error as {
    code?: string;
    detail?: string;
    constraint?: string;
  };
  return (
    pgErr.code === PG_UNIQUE_VIOLATION &&
    ((typeof pgErr.detail === 'string' &&
      pgErr.detail.includes('short_code')) ||
      (typeof pgErr.constraint === 'string' &&
        pgErr.constraint.includes('short_code')))
  );
}

export interface PartLayout {
  partSize: number;
  totalParts: number;
}

@Injectable()
export class VideoUploadsService {
  private readonly logger = new Logger(VideoUploadsService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly dataSource: DataSource,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly videoQueue: Queue<ProcessVideoJobPayload>,
    @Inject(storageConfig.KEY)
    private readonly storageCfg: ConfigType<typeof storageConfig>,
  ) {}

  calculatePartLayout(fileSize: number): PartLayout {
    const defaultPartSize = Math.max(
      this.storageCfg.multipartPartSizeBytes,
      S3_MIN_PART_SIZE_BYTES,
    );

    if (fileSize <= defaultPartSize) {
      return { partSize: defaultPartSize, totalParts: 1 };
    }

    let partSize = defaultPartSize;
    let totalParts = Math.ceil(fileSize / partSize);

    if (totalParts > S3_MAX_PARTS) {
      partSize = Math.ceil(fileSize / S3_MAX_PARTS);
      totalParts = Math.ceil(fileSize / partSize);
    }

    return { partSize, totalParts };
  }

  async initiateUpload(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    if (dto.file_size > this.storageCfg.maxFileSizeBytes) {
      throw new VideoFileTooLargeException(this.storageCfg.maxFileSizeBytes);
    }

    if (
      !ALLOWED_VIDEO_MIME_TYPES.includes(
        dto.content_type as AllowedVideoMimeType,
      )
    ) {
      throw new UnsupportedVideoFormatException(dto.content_type);
    }

    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      throw new VideoUploadNotOwnedException();
    }

    const { partSize, totalParts } = this.calculatePartLayout(dto.file_size);
    const videoId = randomUUID();
    const ext = MIME_TO_EXTENSION[dto.content_type as AllowedVideoMimeType];
    const storageKey = `videos/${videoId}/original.${ext}`;

    const { uploadId } = await this.storageService.createMultipartUpload(
      storageKey,
      dto.content_type,
    );

    try {
      const video = await this.persistDraftWithRetry({
        id: videoId,
        channelId: channel.id,
        title: dto.title.trim(),
        storageKey,
        uploadId,
        originalFilename: dto.filename,
        mimeType: dto.content_type,
        fileSize: String(dto.file_size),
      });

      return {
        video_id: video.id,
        short_code: video.short_code,
        status: video.status,
        title: video.title,
        upload_id: uploadId,
        part_size: partSize,
        total_parts: totalParts,
        expires_in: this.storageCfg.presignedUrlExpiresIn,
      };
    } catch (error) {
      await this.storageService
        .abortMultipartUpload(storageKey, uploadId)
        .catch((abortErr: unknown) => {
          const msg =
            abortErr instanceof Error ? abortErr.message : String(abortErr);
          this.logger.error(
            `Failed to abort orphaned multipart upload ${uploadId}: ${msg}`,
          );
        });
      throw error;
    }
  }

  async getPartUploadUrls(
    userId: string,
    videoId: string,
    partNumbers: number[],
  ): Promise<SignPartUrlsResponseDto> {
    const video = await this.loadOwnedDraftUpload(userId, videoId);
    const { totalParts } = this.calculatePartLayout(Number(video.file_size));
    const uniqueParts = [...new Set(partNumbers)].sort((a, b) => a - b);

    for (const partNumber of uniqueParts) {
      if (partNumber < 1 || partNumber > totalParts) {
        throw new VideoUploadPartInvalidException(
          `Part number ${partNumber} is out of range (1..${totalParts})`,
        );
      }
    }

    const expiresIn = this.storageCfg.presignedUrlExpiresIn;
    const parts = await Promise.all(
      uniqueParts.map(async (partNumber) => ({
        part_number: partNumber,
        url: await this.storageService.getPresignedPartUrl(
          video.storage_key,
          video.upload_id!,
          partNumber,
          expiresIn,
        ),
      })),
    );

    return {
      video_id: video.id,
      upload_id: video.upload_id!,
      expires_in: expiresIn,
      parts,
    };
  }

  async listUploadedParts(
    userId: string,
    videoId: string,
  ): Promise<ListUploadedPartsResponseDto> {
    const video = await this.loadOwnedDraftUpload(userId, videoId);
    const { partSize, totalParts } = this.calculatePartLayout(
      Number(video.file_size),
    );
    const uploadedParts = await this.storageService.listUploadedParts(
      video.storage_key,
      video.upload_id!,
    );

    return {
      video_id: video.id,
      upload_id: video.upload_id!,
      part_size: partSize,
      total_parts: totalParts,
      uploaded_parts: uploadedParts.map((part) => ({
        part_number: part.partNumber,
        etag: part.etag,
        size: part.size,
      })),
    };
  }

  async completeUpload(
    userId: string,
    videoId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.loadOwnedDraftUpload(userId, videoId);

    await this.storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id!,
      dto.parts.map((part) => ({
        partNumber: part.part_number,
        etag: part.etag,
      })),
    );

    const head = await this.storageService.headObject(video.storage_key);
    if (head.contentLength > this.storageCfg.maxFileSizeBytes) {
      await this.storageService
        .deleteObject(video.storage_key)
        .catch(() => undefined);
      throw new VideoFileTooLargeException(this.storageCfg.maxFileSizeBytes);
    }

    video.status = VideoStatus.PROCESSING;
    video.upload_id = null;
    video.file_size = String(head.contentLength);
    video.processing_error = null;
    await this.videoRepository.save(video);

    await this.videoQueue.add(
      PROCESS_VIDEO_JOB,
      {
        videoId: video.id,
        storageKey: video.storage_key,
        mimeType: video.mime_type,
      },
      {
        jobId: `process-${video.id}`,
        attempts: DEFAULT_JOB_ATTEMPTS,
        backoff: {
          type: 'exponential',
          delay: DEFAULT_JOB_BACKOFF_DELAY_MS,
        },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 500 },
      },
    );

    return {
      video_id: video.id,
      short_code: video.short_code,
      status: video.status,
      file_size: head.contentLength,
    };
  }

  async abortUpload(userId: string, videoId: string): Promise<void> {
    const video = await this.loadOwnedDraftUpload(userId, videoId);

    await this.storageService.abortMultipartUpload(
      video.storage_key,
      video.upload_id!,
    );
    await this.videoRepository.delete({ id: video.id });
  }

  async getUploadStatus(
    userId: string,
    videoId: string,
  ): Promise<UploadStatusResponseDto> {
    const video = await this.loadOwnedVideo(userId, videoId);

    return {
      id: video.id,
      short_code: video.short_code,
      title: video.title,
      status: video.status,
      file_size: Number(video.file_size),
      mime_type: video.mime_type,
      duration: video.duration,
      metadata: video.metadata,
      processing_error: video.processing_error,
      stream_url: `/videos/${video.short_code}/stream`,
      download_url: `/videos/${video.short_code}/download`,
      thumbnail_url: video.thumbnail_key
        ? `/videos/${video.short_code}/thumbnail`
        : null,
      created_at: video.created_at,
      processed_at: video.processed_at,
    };
  }

  private async loadOwnedVideo(
    userId: string,
    videoId: string,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { id: videoId },
      relations: { channel: true },
    });

    if (!video) {
      throw new VideoNotFoundException();
    }

    if (video.channel.user_id !== userId) {
      throw new VideoUploadNotOwnedException();
    }

    return video;
  }

  private async loadOwnedDraftUpload(
    userId: string,
    videoId: string,
  ): Promise<Video> {
    const video = await this.loadOwnedVideo(userId, videoId);

    if (video.status !== VideoStatus.DRAFT || !video.upload_id) {
      throw new VideoUploadInvalidStateException();
    }

    return video;
  }

  private async persistDraftWithRetry(input: {
    id: string;
    channelId: string;
    title: string;
    storageKey: string;
    uploadId: string;
    originalFilename: string;
    mimeType: string;
    fileSize: string;
  }): Promise<Video> {
    return this.dataSource.transaction(async (manager) => {
      for (let attempt = 0; attempt < MAX_SHORT_CODE_RETRIES; attempt += 1) {
        const savepoint = `sp_video_draft_${attempt}`;
        await manager.query(`SAVEPOINT ${savepoint}`);
        try {
          const entity = manager.create(Video, {
            id: input.id,
            channel_id: input.channelId,
            title: input.title,
            short_code: generateShortCode(),
            status: VideoStatus.DRAFT,
            storage_key: input.storageKey,
            upload_id: input.uploadId,
            original_filename: input.originalFilename,
            mime_type: input.mimeType,
            file_size: input.fileSize,
          });
          const saved = await manager.save(Video, entity);
          await manager.query(`RELEASE SAVEPOINT ${savepoint}`);
          return saved;
        } catch (error) {
          await manager.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          if (isShortCodeUniqueViolation(error)) {
            continue;
          }
          throw error;
        }
      }

      throw new Error(
        'Failed to generate unique video short_code after max retries',
      );
    });
  }
}
