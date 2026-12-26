import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Readable } from 'node:stream';
import { Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { PublicVideoResponseDto } from './dto/video-response.dto';
import { Video } from './entities/video.entity';
import {
  VideoNotFoundException,
  VideoNotReadyException,
  VideoRangeNotSatisfiableException,
} from './exceptions';
import { parseHttpRange } from './utils/range-parser.util';
import { VideoStatus } from './video-status.enum';
import { STREAM_DEFAULT_CHUNK_SIZE_BYTES } from './videos.constants';

export interface StreamResponsePayload {
  statusCode: 200 | 206;
  stream: Readable;
  headers: Record<string, string>;
}

function sanitizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? 'video';
  const cleaned = base.replace(/[\r\n"]/g, '_').trim();
  return cleaned || 'video';
}

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
  ) {}

  async getPublicVideoByShortCode(
    shortCode: string,
  ): Promise<PublicVideoResponseDto> {
    const video = await this.loadReadyVideo(shortCode, true);

    return {
      short_code: video.short_code,
      url: `/videos/${video.short_code}`,
      title: video.title,
      status: video.status,
      file_size: Number(video.file_size),
      mime_type: video.mime_type,
      duration: video.duration,
      metadata: video.metadata,
      stream_url: `/videos/${video.short_code}/stream`,
      download_url: `/videos/${video.short_code}/download`,
      thumbnail_url: video.thumbnail_key
        ? `/videos/${video.short_code}/thumbnail`
        : null,
      channel: {
        id: video.channel.id,
        name: video.channel.name,
        nickname: video.channel.nickname,
      },
      created_at: video.created_at,
      processed_at: video.processed_at,
    };
  }

  async prepareStream(
    shortCode: string,
    rangeHeader?: string,
  ): Promise<StreamResponsePayload> {
    const video = await this.loadReadyVideo(shortCode, false);
    const fileSize = Number(video.file_size);

    if (rangeHeader) {
      const range = parseHttpRange(
        rangeHeader,
        fileSize,
        STREAM_DEFAULT_CHUNK_SIZE_BYTES,
      );
      if (!range) {
        throw new VideoRangeNotSatisfiableException(fileSize);
      }

      const contentLength = range.end - range.start + 1;
      const obj = await this.storageService.getObjectStream(
        video.storage_key,
        `bytes=${range.start}-${range.end}`,
      );

      return {
        statusCode: 206,
        stream: obj.stream,
        headers: {
          'Content-Type': video.mime_type,
          'Content-Length': String(contentLength),
          'Content-Range': `bytes ${range.start}-${range.end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'public, max-age=3600',
        },
      };
    }

    const obj = await this.storageService.getObjectStream(video.storage_key);
    return {
      statusCode: 200,
      stream: obj.stream,
      headers: {
        'Content-Type': video.mime_type,
        'Content-Length': String(fileSize),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600',
      },
    };
  }

  async prepareDownload(shortCode: string): Promise<StreamResponsePayload> {
    const video = await this.loadReadyVideo(shortCode, false);
    const obj = await this.storageService.getObjectStream(video.storage_key);
    const safeName = sanitizeFilename(video.original_filename);

    return {
      statusCode: 200,
      stream: obj.stream,
      headers: {
        'Content-Type': video.mime_type,
        'Content-Length': String(video.file_size),
        'Content-Disposition': `attachment; filename="${safeName}"`,
      },
    };
  }

  async prepareThumbnail(shortCode: string): Promise<StreamResponsePayload> {
    const video = await this.loadReadyVideo(shortCode, false);
    if (!video.thumbnail_key) {
      throw new VideoNotReadyException();
    }

    const obj = await this.storageService.getObjectStream(video.thumbnail_key);
    const headers: Record<string, string> = {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'public, max-age=86400',
    };
    if (obj.contentLength !== undefined) {
      headers['Content-Length'] = String(obj.contentLength);
    }

    return {
      statusCode: 200,
      stream: obj.stream,
      headers,
    };
  }

  private async loadReadyVideo(
    shortCode: string,
    includeChannel: boolean,
  ): Promise<Video> {
    const video = await this.videoRepository.findOne({
      where: { short_code: shortCode },
      ...(includeChannel ? { relations: { channel: true } } : {}),
    });

    if (!video) {
      throw new VideoNotFoundException();
    }

    if (video.status !== VideoStatus.READY) {
      throw new VideoNotReadyException();
    }

    return video;
  }
}
