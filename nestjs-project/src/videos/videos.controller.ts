import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiProduces,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { SignPartUrlsDto } from './dto/sign-part-urls.dto';
import {
  CompleteUploadResponseDto,
  InitiateUploadResponseDto,
  ListUploadedPartsResponseDto,
  SignPartUrlsResponseDto,
  UploadStatusResponseDto,
} from './dto/upload-response.dto';
import { PublicVideoResponseDto } from './dto/video-response.dto';
import { VideoRangeNotSatisfiableException } from './exceptions';
import { VideoUploadsService } from './video-uploads.service';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(
    private readonly videoUploadsService: VideoUploadsService,
    private readonly videosService: VideosService,
  ) {}

  @Post('uploads')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Initiate a resumable multipart video upload',
    description:
      'Creates a video draft record with a unique short code and initiates an S3/MinIO multipart upload for files up to 10 GiB.',
  })
  @ApiResponse({ status: 201, type: InitiateUploadResponseDto })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  initiateUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videoUploadsService.initiateUpload(user.sub, dto);
  }

  @Post('uploads/:videoId/part-urls')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Sign presigned PUT URLs for multipart upload parts',
  })
  @ApiResponse({ status: 200, type: SignPartUrlsResponseDto })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getPartUploadUrls(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() dto: SignPartUrlsDto,
  ): Promise<SignPartUrlsResponseDto> {
    return this.videoUploadsService.getPartUploadUrls(
      user.sub,
      videoId,
      dto.part_numbers,
    );
  }

  @Get('uploads/:videoId/parts')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List already uploaded parts to resume an interrupted upload',
  })
  @ApiResponse({ status: 200, type: ListUploadedPartsResponseDto })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<ListUploadedPartsResponseDto> {
    return this.videoUploadsService.listUploadedParts(user.sub, videoId);
  }

  @Post('uploads/:videoId/complete')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete a multipart upload and enqueue background processing',
  })
  @ApiResponse({ status: 200, type: CompleteUploadResponseDto })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videoUploadsService.completeUpload(user.sub, videoId, dto);
  }

  @Delete('uploads/:videoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Abort a draft multipart upload and remove the draft record',
  })
  @ApiResponse({ status: 204 })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 502,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async abortUpload(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<void> {
    await this.videoUploadsService.abortUpload(user.sub, videoId);
  }

  @Get('uploads/:videoId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get owner status and processing details for an uploaded video',
  })
  @ApiResponse({ status: 200, type: UploadStatusResponseDto })
  @ApiResponse({
    status: 400,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 403,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getUploadStatus(
    @CurrentUser() user: JwtPayload,
    @Param('videoId', ParseUUIDPipe) videoId: string,
  ): Promise<UploadStatusResponseDto> {
    return this.videoUploadsService.getUploadStatus(user.sub, videoId);
  }

  @Public()
  @Get(':shortCode')
  @ApiOperation({
    summary: 'Get public video metadata and media URLs by unique short code',
  })
  @ApiResponse({ status: 200, type: PublicVideoResponseDto })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getPublicVideo(
    @Param('shortCode') shortCode: string,
  ): Promise<PublicVideoResponseDto> {
    return this.videosService.getPublicVideoByShortCode(shortCode);
  }

  @Public()
  @SkipThrottle()
  @Get(':shortCode/stream')
  @ApiProduces('video/mp4', 'video/webm', 'application/octet-stream')
  @ApiOperation({
    summary: 'Stream a ready video progressively with HTTP Range support',
  })
  @ApiResponse({ status: 200, description: 'Full video stream' })
  @ApiResponse({ status: 206, description: 'Partial content video stream' })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 416,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async streamVideo(
    @Param('shortCode') shortCode: string,
    @Headers('range') rangeHeader: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    try {
      const payload = await this.videosService.prepareStream(
        shortCode,
        rangeHeader,
      );
      res.status(payload.statusCode);
      for (const [header, value] of Object.entries(payload.headers)) {
        res.setHeader(header, value);
      }
      res.on('close', () => {
        if (!payload.stream.destroyed) {
          payload.stream.destroy();
        }
      });
      payload.stream.on('error', () => {
        if (!res.headersSent) {
          res.status(HttpStatus.BAD_GATEWAY).json({
            statusCode: HttpStatus.BAD_GATEWAY,
            error: 'STORAGE_OPERATION_FAILED',
            message: 'Object storage stream failed',
          });
        } else {
          res.destroy();
        }
      });
      payload.stream.pipe(res);
    } catch (error) {
      if (error instanceof VideoRangeNotSatisfiableException) {
        res.setHeader('Content-Range', `bytes */${error.fileSize}`);
      }
      throw error;
    }
  }

  @Public()
  @SkipThrottle()
  @Get(':shortCode/download')
  @ApiProduces('application/octet-stream')
  @ApiOperation({
    summary: 'Download the full video file as an attachment',
  })
  @ApiResponse({ status: 200, description: 'Video file attachment stream' })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async downloadVideo(
    @Param('shortCode') shortCode: string,
    @Res() res: Response,
  ): Promise<void> {
    const payload = await this.videosService.prepareDownload(shortCode);
    res.status(payload.statusCode);
    for (const [header, value] of Object.entries(payload.headers)) {
      res.setHeader(header, value);
    }
    res.on('close', () => {
      if (!payload.stream.destroyed) {
        payload.stream.destroy();
      }
    });
    payload.stream.on('error', () => {
      if (!res.headersSent) {
        res.status(HttpStatus.BAD_GATEWAY).json({
          statusCode: HttpStatus.BAD_GATEWAY,
          error: 'STORAGE_OPERATION_FAILED',
          message: 'Object storage stream failed',
        });
      } else {
        res.destroy();
      }
    });
    payload.stream.pipe(res);
  }

  @Public()
  @SkipThrottle()
  @Get(':shortCode/thumbnail')
  @ApiProduces('image/jpeg')
  @ApiOperation({
    summary: 'Retrieve the generated JPEG thumbnail for a ready video',
  })
  @ApiResponse({ status: 200, description: 'JPEG thumbnail image stream' })
  @ApiResponse({
    status: 404,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getThumbnail(
    @Param('shortCode') shortCode: string,
    @Res() res: Response,
  ): Promise<void> {
    const payload = await this.videosService.prepareThumbnail(shortCode);
    res.status(payload.statusCode);
    for (const [header, value] of Object.entries(payload.headers)) {
      res.setHeader(header, value);
    }
    res.on('close', () => {
      if (!payload.stream.destroyed) {
        payload.stream.destroy();
      }
    });
    payload.stream.on('error', () => {
      if (!res.headersSent) {
        res.status(HttpStatus.BAD_GATEWAY).json({
          statusCode: HttpStatus.BAD_GATEWAY,
          error: 'STORAGE_OPERATION_FAILED',
          message: 'Object storage stream failed',
        });
      } else {
        res.destroy();
      }
    });
    payload.stream.pipe(res);
  }
}
