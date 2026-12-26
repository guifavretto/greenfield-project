import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import { MAX_PART_URLS_PER_REQUEST, S3_MAX_PARTS } from '../videos.constants';

export class SignPartUrlsDto {
  /** Part numbers (1-indexed) to generate presigned PUT URLs for */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_PART_URLS_PER_REQUEST)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(S3_MAX_PARTS, { each: true })
  part_numbers: number[];
}
