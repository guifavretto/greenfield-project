import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { VideoStatus } from '../src/videos/video-status.enum';

const execFileAsync = promisify(execFile);

const TEN_GIB = 10 * 1024 * 1024 * 1024;

function binaryParser(
  res: request.Response,
  callback: (err: Error | null, body: Buffer) => void,
): void {
  const chunks: Buffer[] = [];
  res.on('data', (chunk: Buffer | string) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  });
  res.on('end', () => callback(null, Buffer.concat(chunks)));
  res.on('error', (err: Error) => callback(err, Buffer.alloc(0)));
}

describe('Videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storageService: StorageService;
  let videoRepo: Repository<Video>;
  let throttlerStorage: ThrottlerStorageService;
  let sampleVideoBuffer: Buffer;
  const sampleVideoPath = join(tmpdir(), `streamtube-e2e-${Date.now()}.mp4`);
  const createdKeys: string[] = [];

  beforeAll(async () => {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoPath,
    ]);
    sampleVideoBuffer = await readFile(sampleVideoPath);

    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    storageService = moduleFixture.get(StorageService);
    await storageService.ensureBucket();
    videoRepo = dataSource.getRepository(Video);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    while (createdKeys.length > 0) {
      const key = createdKeys.pop()!;
      await storageService.deleteObject(key).catch(() => undefined);
    }
    await rm(sampleVideoPath, { force: true });
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
  });

  async function registerConfirmAndLogin(email: string): Promise<string> {
    const authService = app.get(AuthService);
    const mailServiceInstance = (
      authService as unknown as {
        mailService: {
          sendConfirmationEmail: (...args: unknown[]) => Promise<void>;
        };
      }
    ).mailService;
    let capturedToken = '';
    jest
      .spyOn(mailServiceInstance, 'sendConfirmationEmail')
      .mockImplementationOnce((_e, _n, token) => {
        capturedToken = String(token);
        return Promise.resolve();
      });

    await request(app.getHttpServer())
      .post('/auth/register')
      .send({ email, password: 'password123' })
      .expect(201);

    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: capturedToken })
      .expect(204);

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: 'password123' })
      .expect(200);

    return (loginRes.body as { access_token: string }).access_token;
  }

  async function pollUntilTerminal(
    token: string,
    videoId: string,
    timeoutMs = 25000,
  ): Promise<Record<string, unknown>> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const res = await request(app.getHttpServer())
        .get(`/videos/uploads/${videoId}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);

      const status = (res.body as { status: VideoStatus }).status;
      if (status === VideoStatus.READY || status === VideoStatus.FAILED) {
        return res.body as Record<string, unknown>;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    throw new Error(
      `Timed out waiting for video ${videoId} to finish processing`,
    );
  }

  it('rejects unauthenticated upload initiation with 401', async () => {
    await request(app.getHttpServer())
      .post('/videos/uploads')
      .send({
        title: 'No Auth',
        filename: 'a.mp4',
        content_type: 'video/mp4',
        file_size: 1024,
      })
      .expect(401);
  });

  it('validates DTO, 10 GiB limit, and supported MIME types', async () => {
    const token = await registerConfirmAndLogin('validator@example.com');

    await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Missing fields' })
      .expect(400);

    const tooLarge = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Huge Video',
        filename: 'huge.mp4',
        content_type: 'video/mp4',
        file_size: TEN_GIB + 1,
      })
      .expect(400);
    expect((tooLarge.body as { error: string }).error).toBe(
      'VIDEO_FILE_TOO_LARGE',
    );

    const badMime = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'PDF Upload',
        filename: 'doc.pdf',
        content_type: 'application/pdf',
        file_size: 1024,
      })
      .expect(400);
    expect((badMime.body as { error: string }).error).toBe(
      'UNSUPPORTED_VIDEO_FORMAT',
    );
  });

  it('enforces ownership, part bounds, and supports aborting a draft upload', async () => {
    const ownerToken = await registerConfirmAndLogin('owner@example.com');
    const otherToken = await registerConfirmAndLogin('other@example.com');

    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        title: 'Owner Draft',
        filename: 'draft.mp4',
        content_type: 'video/mp4',
        file_size: 1024,
      })
      .expect(201);

    const videoId = (initRes.body as { video_id: string }).video_id;

    const forbidden = await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/part-urls`)
      .set('Authorization', `Bearer ${otherToken}`)
      .send({ part_numbers: [1] })
      .expect(403);
    expect((forbidden.body as { error: string }).error).toBe(
      'VIDEO_UPLOAD_NOT_OWNED',
    );

    const invalidPart = await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/part-urls`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ part_numbers: [2] })
      .expect(400);
    expect((invalidPart.body as { error: string }).error).toBe(
      'VIDEO_UPLOAD_PART_INVALID',
    );

    await request(app.getHttpServer())
      .delete(`/videos/uploads/${videoId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(204);

    await request(app.getHttpServer())
      .get(`/videos/uploads/${videoId}`)
      .set('Authorization', `Bearer ${ownerToken}`)
      .expect(404);
  });

  it('runs the full async upload -> worker -> stream/download/thumbnail cycle', async () => {
    const token = await registerConfirmAndLogin('creator@example.com');

    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Full Pipeline Video',
        filename: 'sample.mp4',
        content_type: 'video/mp4',
        file_size: sampleVideoBuffer.length,
      })
      .expect(201);

    const {
      video_id: videoId,
      short_code: shortCode,
      status: initStatus,
    } = initRes.body as {
      video_id: string;
      short_code: string;
      status: string;
    };
    expect(initStatus).toBe(VideoStatus.DRAFT);
    expect(shortCode).toMatch(/^[A-Za-z0-9_-]{11}$/);

    const draftRow = await videoRepo.findOneByOrFail({ id: videoId });
    createdKeys.push(draftRow.storage_key, `thumbnails/${videoId}/thumb.jpg`);

    // Public access while draft must return 409
    const notReadyRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}`)
      .expect(409);
    expect((notReadyRes.body as { error: string }).error).toBe(
      'VIDEO_NOT_READY',
    );

    // Sign presigned part URL
    const partUrlsRes = await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/part-urls`)
      .set('Authorization', `Bearer ${token}`)
      .send({ part_numbers: [1] })
      .expect(200);
    const partUrl = (partUrlsRes.body as { parts: Array<{ url: string }> })
      .parts[0].url;

    // Upload bytes directly to MinIO (bypassing NestJS API)
    const putRes = await fetch(partUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4' },
      body: new Uint8Array(sampleVideoBuffer),
    });
    expect(putRes.ok).toBe(true);
    const etag = putRes.headers.get('etag');
    expect(etag).toBeTruthy();

    // Verify resumable part listing reflects MinIO state
    const partsRes = await request(app.getHttpServer())
      .get(`/videos/uploads/${videoId}/parts`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const partsBody = partsRes.body as {
      uploaded_parts: Array<{ size: number }>;
    };
    expect(partsBody.uploaded_parts).toHaveLength(1);
    expect(partsBody.uploaded_parts[0].size).toBe(sampleVideoBuffer.length);

    // Complete upload and enqueue BullMQ processing job
    const completeRes = await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ part_number: 1, etag }] })
      .expect(200);
    expect((completeRes.body as { status: VideoStatus }).status).toBe(
      VideoStatus.PROCESSING,
    );

    // Wait for live video-worker container to process the video
    const finalStatus = await pollUntilTerminal(token, videoId);
    expect(finalStatus.status).toBe(VideoStatus.READY);
    expect(Number(finalStatus.duration)).toBeGreaterThan(1.5);
    expect((finalStatus.metadata as { width: number }).width).toBe(320);
    expect((finalStatus.metadata as { height: number }).height).toBe(240);
    expect(finalStatus.thumbnail_url).toBe(`/videos/${shortCode}/thumbnail`);

    // Anonymous public video metadata
    const publicRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}`)
      .expect(200);
    const publicBody = publicRes.body as {
      short_code: string;
      channel: { nickname: string };
    };
    expect(publicBody.short_code).toBe(shortCode);
    expect(publicBody.channel.nickname).toBe('creator');

    // Progressive HTTP Range streaming (206 Partial Content)
    const rangeRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/stream`)
      .set('Range', 'bytes=0-511')
      .buffer(true)
      .parse(binaryParser)
      .expect(206);
    expect(rangeRes.headers['content-range']).toBe(
      `bytes 0-511/${sampleVideoBuffer.length}`,
    );
    expect(rangeRes.headers['accept-ranges']).toBe('bytes');
    expect(rangeRes.body as Buffer).toEqual(sampleVideoBuffer.subarray(0, 512));

    // Open-ended Range streaming (206 Partial Content)
    const openRangeRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/stream`)
      .set('Range', 'bytes=0-')
      .buffer(true)
      .parse(binaryParser)
      .expect(206);
    expect((openRangeRes.body as Buffer).length).toBe(sampleVideoBuffer.length);

    // Unsatisfiable range (416)
    await request(app.getHttpServer())
      .get(`/videos/${shortCode}/stream`)
      .set('Range', 'bytes=999999999-')
      .expect(416);

    // Full stream without Range (200)
    const fullStreamRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/stream`)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(fullStreamRes.headers['accept-ranges']).toBe('bytes');
    expect(fullStreamRes.body as Buffer).toEqual(sampleVideoBuffer);

    // Full download with Content-Disposition: attachment
    const downloadRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/download`)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(downloadRes.headers['content-disposition']).toBe(
      'attachment; filename="sample.mp4"',
    );
    expect(downloadRes.body as Buffer).toEqual(sampleVideoBuffer);

    // Generated JPEG thumbnail
    const thumbRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/thumbnail`)
      .buffer(true)
      .parse(binaryParser)
      .expect(200);
    expect(thumbRes.headers['content-type']).toBe('image/jpeg');
    const thumbBuf = thumbRes.body as Buffer;
    expect(thumbBuf[0]).toBe(0xff);
    expect(thumbBuf[1]).toBe(0xd8);
    expect(thumbBuf[2]).toBe(0xff);
  });

  it('transitions corrupt video uploads to failed with processing_error', async () => {
    const token = await registerConfirmAndLogin('corrupt@example.com');
    const garbage = Buffer.from('definitely-not-a-valid-mp4-stream');

    const initRes = await request(app.getHttpServer())
      .post('/videos/uploads')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Corrupt Upload',
        filename: 'broken.mp4',
        content_type: 'video/mp4',
        file_size: garbage.length,
      })
      .expect(201);

    const { video_id: videoId, short_code: shortCode } = initRes.body as {
      video_id: string;
      short_code: string;
    };
    const draftRow = await videoRepo.findOneByOrFail({ id: videoId });
    createdKeys.push(draftRow.storage_key);

    const partUrlsRes = await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/part-urls`)
      .set('Authorization', `Bearer ${token}`)
      .send({ part_numbers: [1] })
      .expect(200);
    const putRes = await fetch(
      (partUrlsRes.body as { parts: Array<{ url: string }> }).parts[0].url,
      { method: 'PUT', body: new Uint8Array(garbage) },
    );
    const etag = putRes.headers.get('etag')!;

    await request(app.getHttpServer())
      .post(`/videos/uploads/${videoId}/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send({ parts: [{ part_number: 1, etag }] })
      .expect(200);

    const finalStatus = await pollUntilTerminal(token, videoId);
    expect(finalStatus.status).toBe(VideoStatus.FAILED);
    expect(finalStatus.processing_error).toBeTruthy();

    const streamRes = await request(app.getHttpServer())
      .get(`/videos/${shortCode}/stream`)
      .expect(409);
    expect((streamRes.body as { error: string }).error).toBe('VIDEO_NOT_READY');
  });
});
