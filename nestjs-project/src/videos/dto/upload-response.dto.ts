import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';
import { VideoMetadataDto } from './video-response.dto';

export class InitiateUploadResponseDto {
  @ApiProperty({ example: 'c4f9b7e2-3a1d-4e5b-9f0c-2d1a3b4c5d6e' })
  video_id: string;

  @ApiProperty({ example: 'aB3_dE9-xYz' })
  short_code: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 'My Video' })
  title: string;

  @ApiProperty({ example: 's3-multipart-upload-id' })
  upload_id: string;

  @ApiProperty({ example: 10485760 })
  part_size: number;

  @ApiProperty({ example: 10 })
  total_parts: number;

  @ApiProperty({ example: 3600 })
  expires_in: number;
}

export class PartUrlItemDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: 'http://minio:9000/streamtube-videos/...' })
  url: string;
}

export class SignPartUrlsResponseDto {
  @ApiProperty({ example: 'c4f9b7e2-3a1d-4e5b-9f0c-2d1a3b4c5d6e' })
  video_id: string;

  @ApiProperty({ example: 's3-multipart-upload-id' })
  upload_id: string;

  @ApiProperty({ example: 3600 })
  expires_in: number;

  @ApiProperty({ type: [PartUrlItemDto] })
  parts: PartUrlItemDto[];
}

export class UploadedPartItemDto {
  @ApiProperty({ example: 1 })
  part_number: number;

  @ApiProperty({ example: '"d41d8cd98f00b204e9800998ecf8427e"' })
  etag: string;

  @ApiProperty({ example: 10485760 })
  size: number;
}

export class ListUploadedPartsResponseDto {
  @ApiProperty({ example: 'c4f9b7e2-3a1d-4e5b-9f0c-2d1a3b4c5d6e' })
  video_id: string;

  @ApiProperty({ example: 's3-multipart-upload-id' })
  upload_id: string;

  @ApiProperty({ example: 10485760 })
  part_size: number;

  @ApiProperty({ example: 10 })
  total_parts: number;

  @ApiProperty({ type: [UploadedPartItemDto] })
  uploaded_parts: UploadedPartItemDto[];
}

export class CompleteUploadResponseDto {
  @ApiProperty({ example: 'c4f9b7e2-3a1d-4e5b-9f0c-2d1a3b4c5d6e' })
  video_id: string;

  @ApiProperty({ example: 'aB3_dE9-xYz' })
  short_code: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.PROCESSING })
  status: VideoStatus;

  @ApiProperty({ example: 104857600 })
  file_size: number;
}

export class UploadStatusResponseDto {
  @ApiProperty({ example: 'c4f9b7e2-3a1d-4e5b-9f0c-2d1a3b4c5d6e' })
  id: string;

  @ApiProperty({ example: 'aB3_dE9-xYz' })
  short_code: string;

  @ApiProperty({ example: 'My Video' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({ example: 104857600 })
  file_size: number;

  @ApiProperty({ example: 'video/mp4' })
  mime_type: string;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 120.5 })
  duration: number | null;

  @ApiPropertyOptional({ type: VideoMetadataDto, nullable: true })
  metadata: VideoMetadataDto | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: null })
  processing_error: string | null;

  @ApiProperty({ example: '/videos/aB3_dE9-xYz/stream' })
  stream_url: string;

  @ApiProperty({ example: '/videos/aB3_dE9-xYz/download' })
  download_url: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '/videos/aB3_dE9-xYz/thumbnail',
  })
  thumbnail_url: string | null;

  @ApiProperty({ example: '2026-12-26T12:00:00.000Z' })
  created_at: Date;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    example: '2026-12-26T12:00:05.000Z',
  })
  processed_at: Date | null;
}
