---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-26T10:52:00-03:00"
  "bullmq":
    version: "^5.81.6"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-26T10:52:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-26T10:52:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1197.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-26T10:52:00-03:00"
  "ioredis":
    version: "^5.11.1"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-26T14:48:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T11:37:20-03:00"
---

# phase-03-videos — Library References

## @nestjs/bullmq

- **Context7 ID:** `/nestjs/bull`
- **Core APIs:**
  - `BullModule.forRootAsync({ inject: [queueConfig.KEY], useFactory: (cfg) => ({ connection, prefix }) })` — registers global Redis connection and key prefix asynchronously using NestJS `ConfigType`.
  - `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })` — registers a named queue inside the owning module.
  - `@InjectQueue(VIDEO_PROCESSING_QUEUE)` — injects typed `Queue<ProcessVideoJobPayload>` into producer services.
  - `@Processor(queueName)` extending `WorkerHost` — MUST extend `WorkerHost` and implement `async process(job: Job<T>): Promise<void>`, otherwise NestJS throws `InvalidProcessorClassError`.
  - `@OnWorkerEvent('completed' | 'failed')` — binds listener directly to the underlying BullMQ `Worker` instance. Listeners on request-scoped processors are skipped with a warning, so keep processors default singleton scope.

## bullmq

- **Context7 ID:** `/taskforcesh/bullmq`
- **Core APIs & Gotchas:**
  - `queue.add(name, data, { jobId, attempts: 3, backoff: { type: 'exponential', delay: 2000 }, removeOnComplete, removeOnFail })` — exponential delay follows `2^(attempts - 1) * delay` ms. Without `attempts`, failed jobs are not retried.
  - `UnrecoverableError` — throwing this inside `process()` moves the job directly to the `failed` set without further retries, overriding `attempts`.
  - **`attemptsMade` timing gotcha:** `this.attemptsMade += 1` executes **after** `moveToFailed`/`moveToCompleted` inside BullMQ. Verify terminal failure in `@OnWorkerEvent('failed')` using `err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1)`.

## @aws-sdk/client-s3

- **Context7 ID:** `/aws/aws-sdk-js-v3`
- **Core APIs & Gotchas:**
  - `new S3Client({ endpoint, forcePathStyle: true, region, credentials, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' })` — `forcePathStyle: true` places the bucket in the URL path (`http://minio:9000/bucket/key`), required for MinIO/local S3-compatible servers.
  - **Flexible checksum gotcha:** AWS SDK v3's flexible checksum middleware can rewrite streaming `Content-Length` into `aws-chunked` encoding with `x-amz-trailer`. Setting `requestChecksumCalculation: 'WHEN_REQUIRED'` and `responseChecksumValidation: 'WHEN_REQUIRED'` keeps presigned `UploadPartCommand` requests compatible with plain HTTP `PUT` uploads against MinIO.
  - Multipart commands: `CreateMultipartUploadCommand`, `UploadPartCommand`, `ListPartsCommand`, `CompleteMultipartUploadCommand` (parts sorted ascending by `PartNumber`), `AbortMultipartUploadCommand`.
  - Object/bucket commands: `HeadBucketCommand`, `CreateBucketCommand`, `HeadObjectCommand`, `GetObjectCommand` (accepts `Range: "bytes=start-end"`), `PutObjectCommand`, `DeleteObjectCommand`.
  - Always call `client.destroy()` in `OnModuleDestroy` to release HTTP keep-alive handles in tests and shutdown.

## @aws-sdk/s3-request-presigner

- **Context7 ID:** `/aws/aws-sdk-js-v3`
- **Core APIs:**
  - `getSignedUrl(client, command, { expiresIn })` — signs any S3 command using Signature V4. Default `expiresIn` is `900` seconds (15 minutes). Pass a dedicated `presignClient` configured with `S3_PUBLIC_ENDPOINT` for client-facing upload URLs, and `internalClient` (`S3_ENDPOINT`) for internal FFmpeg reads.
