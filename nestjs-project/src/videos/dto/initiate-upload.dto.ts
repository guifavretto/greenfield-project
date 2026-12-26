import { IsInt, IsNotEmpty, IsString, MaxLength, Min } from 'class-validator';

export class InitiateUploadDto {
  /** Initial title for the video draft */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  /** Original filename including extension (e.g., demo.mp4) */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /** MIME type of the video file (e.g., video/mp4) */
  @IsString()
  @IsNotEmpty()
  content_type: string;

  /** Total file size in bytes (up to 10 GiB) */
  @IsInt()
  @Min(1)
  file_size: number;
}
