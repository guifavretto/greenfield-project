import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { Logger } from '@nestjs/common';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { StorageOperationFailedException } from '../videos/exceptions';
import { StorageService } from './storage.service';

jest.mock('@aws-sdk/client-s3', () => {
  const actual =
    jest.requireActual<typeof import('@aws-sdk/client-s3')>(
      '@aws-sdk/client-s3',
    );
  return {
    ...actual,
    S3Client: jest.fn(),
  };
});

jest.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: jest.fn(),
}));

const mockedGetSignedUrl = getSignedUrl as jest.MockedFunction<
  typeof getSignedUrl
>;
const MockedS3Client = S3Client as jest.MockedClass<typeof S3Client>;

describe('StorageService (unit)', () => {
  let internalSend: jest.Mock;
  let internalDestroy: jest.Mock;
  let presignDestroy: jest.Mock;
  let service: StorageService;
  let logSpies: jest.SpyInstance[] = [];

  beforeAll(() => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    ];
  });

  afterAll(() => {
    for (const spy of logSpies) {
      spy.mockRestore();
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    internalSend = jest.fn();
    internalDestroy = jest.fn();
    presignDestroy = jest.fn();

    MockedS3Client.mockImplementationOnce(
      () =>
        ({
          send: internalSend,
          destroy: internalDestroy,
        }) as unknown as S3Client,
    ).mockImplementationOnce(
      () =>
        ({ send: jest.fn(), destroy: presignDestroy }) as unknown as S3Client,
    );

    service = new StorageService({
      endpoint: 'http://minio:9000',
      publicEndpoint: 'http://localhost:9000',
      region: 'us-east-1',
      accessKeyId: 'streamtube',
      secretAccessKey: 'streamtube123',
      bucket: 'streamtube-videos',
      presignedUrlExpiresIn: 3600,
      maxFileSizeBytes: 10737418240,
      multipartPartSizeBytes: 10485760,
    });
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('creates bucket when HeadBucket returns 404', async () => {
    internalSend
      .mockRejectedValueOnce({
        name: 'NotFound',
        $metadata: { httpStatusCode: 404 },
      })
      .mockResolvedValueOnce({});

    await service.ensureBucket();

    const calls = internalSend.mock.calls as unknown[][];
    expect(calls[0][0]).toBeInstanceOf(HeadBucketCommand);
    expect(calls[1][0]).toBeInstanceOf(CreateBucketCommand);
  });

  it('uses presignClient for UploadPartCommand and internalClient for internal GET URL', async () => {
    mockedGetSignedUrl
      .mockResolvedValueOnce('http://localhost:9000/signed-part')
      .mockResolvedValueOnce('http://minio:9000/signed-get');

    const partUrl = await service.getPresignedPartUrl(
      'videos/1/original.mp4',
      'up-1',
      2,
      120,
    );
    const getUrl = await service.getInternalPresignedGetUrl(
      'videos/1/original.mp4',
      300,
    );

    expect(partUrl).toBe('http://localhost:9000/signed-part');
    expect(getUrl).toBe('http://minio:9000/signed-get');

    const [partClient, partCommand, partOpts] =
      mockedGetSignedUrl.mock.calls[0];
    const [getClient, getCommand, getOpts] = mockedGetSignedUrl.mock.calls[1];

    expect(partClient).not.toBe(getClient);
    expect(partCommand).toBeInstanceOf(UploadPartCommand);
    expect(partOpts).toEqual({ expiresIn: 120 });
    expect(getCommand).toBeInstanceOf(GetObjectCommand);
    expect(getOpts).toEqual({ expiresIn: 300 });
  });

  it('paginates and sorts listUploadedParts results', async () => {
    internalSend
      .mockResolvedValueOnce({
        Parts: [{ PartNumber: 2, ETag: '"e2"', Size: 500 }],
        IsTruncated: true,
        NextPartNumberMarker: 2,
      })
      .mockResolvedValueOnce({
        Parts: [{ PartNumber: 1, ETag: '"e1"', Size: 500 }],
        IsTruncated: false,
      });

    const parts = await service.listUploadedParts(
      'videos/1/original.mp4',
      'up-1',
    );

    const calls = internalSend.mock.calls as unknown[][];
    expect(internalSend).toHaveBeenCalledTimes(2);
    expect(calls[0][0]).toBeInstanceOf(ListPartsCommand);
    expect(parts).toEqual([
      { partNumber: 1, etag: '"e1"', size: 500 },
      { partNumber: 2, etag: '"e2"', size: 500 },
    ]);
  });

  it('sorts parts ascending before sending CompleteMultipartUploadCommand', async () => {
    internalSend.mockResolvedValueOnce({ ETag: '"final"' });

    const result = await service.completeMultipartUpload(
      'videos/1/original.mp4',
      'up-1',
      [
        { partNumber: 3, etag: '"e3"' },
        { partNumber: 1, etag: '"e1"' },
        { partNumber: 2, etag: '"e2"' },
      ],
    );

    const calls = internalSend.mock.calls as unknown[][];
    const cmd = calls[0][0] as CompleteMultipartUploadCommand;
    expect(cmd).toBeInstanceOf(CompleteMultipartUploadCommand);
    expect(cmd.input.MultipartUpload?.Parts).toEqual([
      { PartNumber: 1, ETag: '"e1"' },
      { PartNumber: 2, ETag: '"e2"' },
      { PartNumber: 3, ETag: '"e3"' },
    ]);
    expect(result).toEqual({ etag: '"final"' });
  });

  it('delegates createMultipartUpload, abort, head, put, getStream, and delete', async () => {
    const stream = Readable.from(['abc']);
    internalSend
      .mockResolvedValueOnce({ UploadId: 'up-1' })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        ContentLength: 100,
        ContentType: 'video/mp4',
        ETag: '"e"',
      })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        Body: stream,
        ContentLength: 3,
        ContentRange: 'bytes 0-2/100',
      })
      .mockResolvedValueOnce({});

    expect(await service.createMultipartUpload('k', 'video/mp4')).toEqual({
      uploadId: 'up-1',
    });
    await service.abortMultipartUpload('k', 'up-1');
    expect(await service.headObject('k')).toEqual({
      contentLength: 100,
      contentType: 'video/mp4',
      etag: '"e"',
    });
    await service.putObject('k', Buffer.from('x'), 'image/jpeg');
    const obj = await service.getObjectStream('k', 'bytes=0-2');
    expect(obj.contentRange).toBe('bytes 0-2/100');
    await service.deleteObject('k');

    const calls = internalSend.mock.calls as unknown[][];
    expect(calls[0][0]).toBeInstanceOf(CreateMultipartUploadCommand);
    expect(calls[1][0]).toBeInstanceOf(AbortMultipartUploadCommand);
    expect(calls[2][0]).toBeInstanceOf(HeadObjectCommand);
    expect(calls[3][0]).toBeInstanceOf(PutObjectCommand);
    expect(calls[4][0]).toBeInstanceOf(GetObjectCommand);
    expect(calls[5][0]).toBeInstanceOf(DeleteObjectCommand);
  });

  it('wraps S3 errors into StorageOperationFailedException', async () => {
    internalSend.mockRejectedValueOnce(new Error('network down'));

    await expect(service.headObject('missing')).rejects.toThrow(
      StorageOperationFailedException,
    );
  });

  it('destroys both clients on module destroy', () => {
    service.onModuleDestroy();
    expect(internalDestroy).toHaveBeenCalledTimes(1);
    expect(presignDestroy).toHaveBeenCalledTimes(1);
  });
});
