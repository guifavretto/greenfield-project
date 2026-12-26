import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VideoStatus } from '../video-status.enum';

export class VideoMetadataDto {
  @ApiProperty({ example: 1280 })
  width: number;

  @ApiProperty({ example: 720 })
  height: number;

  @ApiProperty({ example: 'h264' })
  codec: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'aac' })
  audio_codec: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 2500000 })
  bitrate: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 30 })
  fps: number | null;

  @ApiProperty({ example: 'mov,mp4,m4a,3gp,3g2,mj2' })
  format: string;
}

export class VideoChannelSummaryDto {
  @ApiProperty({ example: 'b1f2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d' })
  id: string;

  @ApiProperty({ example: 'john' })
  name: string;

  @ApiProperty({ example: 'john' })
  nickname: string;
}

export class PublicVideoResponseDto {
  @ApiProperty({ example: 'aB3_dE9-xYz' })
  short_code: string;

  @ApiProperty({ example: '/videos/aB3_dE9-xYz' })
  url: string;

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

  @ApiProperty({ type: VideoChannelSummaryDto })
  channel: VideoChannelSummaryDto;

  @ApiProperty({ example: '2026-12-26T12:00:00.000Z' })
  created_at: Date;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    example: '2026-12-26T12:00:05.000Z',
  })
  processed_at: Date | null;
}
