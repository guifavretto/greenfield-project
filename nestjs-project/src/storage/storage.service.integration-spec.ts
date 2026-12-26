import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let storageService: StorageService;
  const createdKeys: string[] = [];
  let logSpies: jest.SpyInstance[] = [];

  beforeAll(async () => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    ];
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig],
        }),
        StorageModule,
      ],
    }).compile();

    storageService = moduleRef.get(StorageService);
    await storageService.ensureBucket();
  });

  afterEach(async () => {
    while (createdKeys.length > 0) {
      const key = createdKeys.pop()!;
      await storageService.deleteObject(key).catch(() => undefined);
    }
  });

  afterAll(() => {
    for (const spy of logSpies) {
      spy.mockRestore();
    }
  });

  it('completes a multipart upload via direct presigned PUT, lists parts, heads, and streams byte ranges', async () => {
    const key = `test-integration/multipart-${Date.now()}.bin`;
    createdKeys.push(key);
    const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');

    const { uploadId } = await storageService.createMultipartUpload(
      key,
      'application/octet-stream',
    );
    const partUrl = await storageService.getPresignedPartUrl(key, uploadId, 1);

    const putRes = await fetch(partUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: payload,
    });
    expect(putRes.ok).toBe(true);
    const etag = putRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const parts = await storageService.listUploadedParts(key, uploadId);
    expect(parts).toHaveLength(1);
    expect(parts[0].partNumber).toBe(1);
    expect(parts[0].size).toBe(payload.length);

    await storageService.completeMultipartUpload(key, uploadId, [
      { partNumber: 1, etag: etag! },
    ]);

    const head = await storageService.headObject(key);
    expect(head.contentLength).toBe(payload.length);

    const rangeResult = await storageService.getObjectStream(key, 'bytes=0-9');
    const chunks: Buffer[] = [];
    for await (const chunk of rangeResult.stream) {
      chunks.push(
        Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
      );
    }
    expect(Buffer.concat(chunks).toString()).toBe('0123456789');
    expect(rangeResult.contentRange).toBe(`bytes 0-9/${payload.length}`);
  });

  it('puts, reads internal presigned URL, and deletes an object', async () => {
    const key = `test-integration/simple-${Date.now()}.jpg`;
    createdKeys.push(key);
    const data = Buffer.from('fake-image-bytes');

    await storageService.putObject(key, data, 'image/jpeg');
    const presignedGet = await storageService.getInternalPresignedGetUrl(
      key,
      60,
    );
    const getRes = await fetch(presignedGet);
    expect(getRes.ok).toBe(true);
    expect(Buffer.from(await getRes.arrayBuffer())).toEqual(data);

    await storageService.deleteObject(key);
    createdKeys.pop();
    await expect(storageService.headObject(key)).rejects.toThrow();
  });

  it('aborts a multipart upload cleanly', async () => {
    const key = `test-integration/abort-${Date.now()}.mp4`;
    const { uploadId } = await storageService.createMultipartUpload(
      key,
      'video/mp4',
    );

    await expect(
      storageService.abortMultipartUpload(key, uploadId),
    ).resolves.toBeUndefined();
  });
});
