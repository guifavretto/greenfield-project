import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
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
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import storageConfig from '../config/storage.config';
import { StorageOperationFailedException } from '../videos/exceptions';

export interface UploadedPartInfo {
  partNumber: number;
  etag: string;
  size: number;
}

export interface CompletePartInput {
  partNumber: number;
  etag: string;
}

export interface ObjectMetadata {
  contentLength: number;
  contentType?: string;
  etag?: string;
}

export interface ObjectStreamResult {
  stream: Readable;
  contentLength?: number;
  contentType?: string;
  contentRange?: string;
}

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  private readonly internalClient: S3Client;
  private readonly presignClient: S3Client;

  constructor(
    @Inject(storageConfig.KEY)
    private readonly config: ConfigType<typeof storageConfig>,
  ) {
    const baseClientConfig = {
      region: config.region,
      forcePathStyle: true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
    };

    this.internalClient = new S3Client({
      ...baseClientConfig,
      endpoint: config.endpoint,
    });

    this.presignClient =
      config.publicEndpoint && config.publicEndpoint !== config.endpoint
        ? new S3Client({
            ...baseClientConfig,
            endpoint: config.publicEndpoint,
          })
        : this.internalClient;
  }

  onModuleDestroy(): void {
    this.internalClient.destroy();
    if (this.presignClient !== this.internalClient) {
      this.presignClient.destroy();
    }
  }

  async ensureBucket(): Promise<void> {
    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.config.bucket }),
      );
    } catch (error) {
      const metadata = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata;
      const errName = (error as { name?: string })?.name;
      if (
        metadata?.httpStatusCode === 404 ||
        errName === 'NotFound' ||
        errName === 'NoSuchBucket'
      ) {
        await this.internalClient.send(
          new CreateBucketCommand({ Bucket: this.config.bucket }),
        );
        return;
      }
      this.rethrowStorageError('ensureBucket', error);
    }
  }

  async createMultipartUpload(
    key: string,
    contentType: string,
  ): Promise<{ uploadId: string }> {
    try {
      const response = await this.internalClient.send(
        new CreateMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          ContentType: contentType,
        }),
      );

      if (!response.UploadId) {
        throw new Error('Missing UploadId in CreateMultipartUpload response');
      }

      return { uploadId: response.UploadId };
    } catch (error) {
      this.rethrowStorageError('createMultipartUpload', error);
    }
  }

  async getPresignedPartUrl(
    key: string,
    uploadId: string,
    partNumber: number,
    expiresIn?: number,
  ): Promise<string> {
    try {
      const command = new UploadPartCommand({
        Bucket: this.config.bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      });

      return await getSignedUrl(this.presignClient, command, {
        expiresIn: expiresIn ?? this.config.presignedUrlExpiresIn,
      });
    } catch (error) {
      this.rethrowStorageError('getPresignedPartUrl', error);
    }
  }

  async listUploadedParts(
    key: string,
    uploadId: string,
  ): Promise<UploadedPartInfo[]> {
    try {
      const parts: UploadedPartInfo[] = [];
      let partNumberMarker: string | undefined;
      let isTruncated = true;

      while (isTruncated) {
        const response = await this.internalClient.send(
          new ListPartsCommand({
            Bucket: this.config.bucket,
            Key: key,
            UploadId: uploadId,
            PartNumberMarker: partNumberMarker,
          }),
        );

        for (const part of response.Parts ?? []) {
          if (
            typeof part.PartNumber === 'number' &&
            typeof part.ETag === 'string'
          ) {
            parts.push({
              partNumber: part.PartNumber,
              etag: part.ETag,
              size: part.Size ?? 0,
            });
          }
        }

        isTruncated = Boolean(response.IsTruncated);
        partNumberMarker =
          response.NextPartNumberMarker !== undefined
            ? String(response.NextPartNumberMarker)
            : undefined;

        if (isTruncated && !partNumberMarker) {
          break;
        }
      }

      return parts.sort((a, b) => a.partNumber - b.partNumber);
    } catch (error) {
      this.rethrowStorageError('listUploadedParts', error);
    }
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: CompletePartInput[],
  ): Promise<{ etag?: string }> {
    try {
      const sortedParts = [...parts]
        .sort((a, b) => a.partNumber - b.partNumber)
        .map((part) => ({
          PartNumber: part.partNumber,
          ETag: part.etag,
        }));

      const response = await this.internalClient.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          UploadId: uploadId,
          MultipartUpload: { Parts: sortedParts },
        }),
      );

      return { etag: response.ETag };
    } catch (error) {
      this.rethrowStorageError('completeMultipartUpload', error);
    }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.internalClient.send(
        new AbortMultipartUploadCommand({
          Bucket: this.config.bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      this.rethrowStorageError('abortMultipartUpload', error);
    }
  }

  async headObject(key: string): Promise<ObjectMetadata> {
    try {
      const response = await this.internalClient.send(
        new HeadObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
        }),
      );

      return {
        contentLength: response.ContentLength ?? 0,
        contentType: response.ContentType,
        etag: response.ETag,
      };
    } catch (error) {
      this.rethrowStorageError('headObject', error);
    }
  }

  async getObjectStream(
    key: string,
    range?: string,
  ): Promise<ObjectStreamResult> {
    try {
      const response = await this.internalClient.send(
        new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          ...(range ? { Range: range } : {}),
        }),
      );

      if (!response.Body) {
        throw new Error(`Empty response body for key ${key}`);
      }

      return {
        stream: response.Body as Readable,
        contentLength: response.ContentLength,
        contentType: response.ContentType,
        contentRange: response.ContentRange,
      };
    } catch (error) {
      this.rethrowStorageError('getObjectStream', error);
    }
  }

  async getInternalPresignedGetUrl(
    key: string,
    expiresIn?: number,
  ): Promise<string> {
    try {
      const command = new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
      });

      return await getSignedUrl(this.internalClient, command, {
        expiresIn: expiresIn ?? this.config.presignedUrlExpiresIn,
      });
    } catch (error) {
      this.rethrowStorageError('getInternalPresignedGetUrl', error);
    }
  }

  async putObject(
    key: string,
    body: Buffer | Readable,
    contentType: string,
  ): Promise<void> {
    try {
      await this.internalClient.send(
        new PutObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    } catch (error) {
      this.rethrowStorageError('putObject', error);
    }
  }

  async deleteObject(key: string): Promise<void> {
    try {
      await this.internalClient.send(
        new DeleteObjectCommand({
          Bucket: this.config.bucket,
          Key: key,
        }),
      );
    } catch (error) {
      this.rethrowStorageError('deleteObject', error);
    }
  }

  private rethrowStorageError(operation: string, error: unknown): never {
    const message = error instanceof Error ? error.message : String(error);
    this.logger.error(`Storage operation "${operation}" failed: ${message}`);
    throw new StorageOperationFailedException(
      `Object storage operation "${operation}" failed`,
    );
  }
}
