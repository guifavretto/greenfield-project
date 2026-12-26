import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { S3_MAX_PARTS } from '../videos.constants';

export class CompleteUploadPartDto {
  /** 1-indexed multipart upload part number */
  @IsInt()
  @Min(1)
  @Max(S3_MAX_PARTS)
  part_number: number;

  /** ETag returned by S3/MinIO when the part was uploaded */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** List of uploaded parts with their ETags */
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CompleteUploadPartDto)
  parts: CompleteUploadPartDto[];
}
