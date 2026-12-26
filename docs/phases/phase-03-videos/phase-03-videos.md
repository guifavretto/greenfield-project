---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-26T11:39:00-03:00"
  docs/phases/phase-03-videos/validation.md: "2026-12-26T11:39:00-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-26T11:39:00-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T11:37:20-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the StreamTube backend video upload, storage, async FFmpeg processing worker, unique short URL, progressive HTTP Range streaming, and download capabilities in `nestjs-project/`, backed by real MinIO (S3), Redis/BullMQ, and a dedicated `video-worker` container.

## Step Implementations

### SI-03.1 — Dependencies, Configuration Namespaces, Dockerfiles & Docker Compose

**Description:** Add S3/BullMQ packages, storage and queue configuration namespaces with Joi validation, FFmpeg-equipped Dockerfiles, and MinIO/Redis/`video-worker` services to `compose.yaml`.

**Technical actions:**
1. Update `Dockerfile.dev` and add `Dockerfile.worker` installing `ffmpeg` (`node:25.6.0-slim`).
2. Add `minio`, `minio-init`, `redis`, and `video-worker` services plus named volumes to `nestjs-project/compose.yaml`, updating `nestjs-api` `depends_on` (per `phase-03-videos/TD-01`, `TD-02`, `TD-04`).
3. Install `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@nestjs/bullmq`, and `bullmq` inside `nestjs-api`, and add `start:worker` / `start:worker:dev` scripts to `package.json`.
4. Add `src/config/storage.config.ts`, `src/config/queue.config.ts`, and extend `src/config/env.validation.ts`, `.env.example`, and `.env` (per `phase-03-videos/TD-02`, `TD-08`).
5. Update `library-refs.md` with exact installed dependency versions.

**Tests:** _(empty — infra and configuration wiring verified via container healthchecks, `ffmpeg -version`, and `npx tsc --noEmit`)_

**Dependencies:** none

**Acceptance criteria:**
- `minio`, `redis`, `db`, `mailpit`, and `nestjs-api` run cleanly in Docker Compose with `minio-init` exiting 0 and creating bucket `streamtube-videos`.
- `ffmpeg` and `ffprobe` are available inside both `nestjs-api` and `video-worker` images.
- `envValidationSchema` validates and defaults all storage, video limit, Redis, BullMQ, and worker env vars using Docker service names (`minio`, `redis`, `db`).
- `npx tsc --noEmit` exits 0.

---

### SI-03.2 — Object Storage Module (`src/storage/`)

**Description:** Build `StorageModule` and `StorageService` encapsulating AWS SDK v3 S3/MinIO operations with dual internal/public clients and checksum compatibility for presigned multipart uploads.

**Technical actions:**
1. Implement `src/storage/storage.service.ts` with `internalClient` (`S3_ENDPOINT`) and `presignClient` (`S3_PUBLIC_ENDPOINT ?? S3_ENDPOINT`), both configured with `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'`, and `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-02`).
2. Expose `ensureBucket`, `createMultipartUpload`, `getPresignedPartUrl`, `listUploadedParts` (paginated), `completeMultipartUpload` (parts sorted ascending), `abortMultipartUpload`, `headObject`, `getObjectStream` (optional `Range`), `getInternalPresignedGetUrl`, `putObject`, and `deleteObject`.
3. Close S3 client sockets cleanly in `OnModuleDestroy`.
4. Create `src/storage/storage.module.ts` exporting `StorageService`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Unit | `src/storage/storage.service.spec.ts` |
| `StorageService` (real MinIO) | Integration | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit (DI) | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**
- Presigned `UploadPartCommand` URLs accept plain HTTP `PUT` requests directly against MinIO without checksum/SigV4 errors.
- `listUploadedParts` returns uploaded part numbers, ETags, and sizes across pages.
- `completeMultipartUpload` sorts parts ascending by `partNumber` before sending `CompleteMultipartUploadCommand`.
- `getObjectStream` with `Range: bytes=0-9` returns the exact 10-byte slice and `contentRange` header.
- `StorageModule` compiles cleanly with `ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] })`.

---

### SI-03.3 — Video Entity, Channel Relation & TypeORM Migration

**Description:** Create the `Video` entity linked to `Channel`, generate and apply the `CreateVideos` migration, and update shared test helpers and migration integration tests.

**Technical actions:**
1. Add `src/videos/video-status.enum.ts` (`draft`, `processing`, `ready`, `failed`) and `src/videos/video.types.ts` (`VideoMetadata`) (per `phase-03-videos/TD-07`).
2. Create `src/videos/entities/video.entity.ts` mapping table `videos` with UUID PK, `channel_id` FK (`ON DELETE CASCADE`), `short_code` unique, `status` enum, storage/thumbnail keys, `upload_id`, `file_size` (`bigint`), `duration`, `metadata` (`jsonb`), `processing_error`, `processed_at`, and timestamps.
3. Add `@OneToMany(() => Video, (video) => video.channel)` on `src/channels/entities/channel.entity.ts`.
4. Generate `src/database/migrations/<timestamp>-CreateVideos.ts` via TypeORM CLI and execute `npm run migration:run`.
5. Update `src/test/create-test-data-source.ts` (`ALL_ENTITIES` + `cleanAllTables` deleting `"videos"` before `"channels"`) and `src/database/migrations.integration-spec.ts` (`CreateVideos`, `'videos'`, and `DROP TYPE IF EXISTS "public"."video_status_enum"`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` entity constraints/defaults | Integration | `src/videos/entities/video.entity.integration-spec.ts` |
| `CreateVideos` migration up/down | Integration | `src/database/migrations.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**
- `videos` table exists with `video_status_enum` defaulting to `'draft'`.
- Duplicate `short_code` values are rejected by a PostgreSQL unique constraint.
- Deleting a `Channel` cascades to delete its `Video` rows.
- `file_size` stores values up to 10 GiB (`10737418240`) accurately as `bigint`.
- `migrations.integration-spec.ts` applies and reverts `CreateVideos` cleanly on a fresh schema.

---

### SI-03.4 — Utilities (`short_code`, HTTP `Range` Parser) & Video Domain Exceptions

**Description:** Implement the cryptographic URL-safe short code generator, HTTP `Range` header parser, and all video/storage `DomainException` subclasses.

**Technical actions:**
1. Create `src/videos/utils/short-code.util.ts` generating 11-char URL-safe codes (`[A-Za-z0-9_-]`) via `crypto.randomBytes` with `byte & 63` (zero modulo bias) (per `phase-03-videos/TD-05`).
2. Create `src/videos/utils/range-parser.util.ts` parsing `bytes=start-end`, open-ended `bytes=start-` (bounded by `maxChunkSize`), and suffix `bytes=-suffix` ranges (per `phase-03-videos/TD-06`).
3. Create 9 `DomainException` subclasses under `src/videos/exceptions/` matching the Error Catalog (`index.ts` barrel export).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `generateShortCode` | Unit | `src/videos/utils/short-code.util.spec.ts` |
| `parseHttpRange` | Unit | `src/videos/utils/range-parser.util.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**
- `generateShortCode()` produces 11-character strings matching `/^[A-Za-z0-9_-]{11}$/` with high uniqueness across sample batches.
- `parseHttpRange()` clamps open-ended ranges to `maxChunkSize`, handles suffix ranges, and returns `null` for malformed, multi-range, reversed, or out-of-bounds ranges.
- All 9 video exceptions extend `DomainException` with exact error codes and HTTP statuses from the Error Catalog.

---

### SI-03.5 — Queue Infrastructure, `ChannelsService.findByUserId` & `VideosModule` Wiring

**Description:** Wire BullMQ globally in `AppModule`, expose channel lookup by user ID on `ChannelsService`, define video constants/job payload types, and create `VideosModule`.

**Technical actions:**
1. Create `src/videos/videos.constants.ts` defining `VIDEO_PROCESSING_QUEUE`, `PROCESS_VIDEO_JOB`, `ALLOWED_VIDEO_MIME_TYPES`, `MIME_TO_EXTENSION`, S3 part bounds, streaming chunk size, and `ProcessVideoJobPayload` (per `phase-03-videos/TD-01`, `TD-08`).
2. Add `findByUserId(userId: string): Promise<Channel | null>` to `src/channels/channels.service.ts`.
3. Update `src/app.module.ts` to load `storageConfig` and `queueConfig`, register `BullModule.forRootAsync(...)` with `prefix: cfg.prefix`, and import `StorageModule` and `VideosModule`.
4. Create `src/videos/videos.module.ts` importing `TypeOrmModule.forFeature([Video])`, `BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE })`, `StorageModule`, and `ChannelsModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `ChannelsService.findByUserId` | Integration | `src/channels/channels.service.integration-spec.ts` |
| `VideosModule` | Unit (DI) | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4

**Acceptance criteria:**
- `ChannelsService.findByUserId` returns the user's channel when present and `null` otherwise.
- `BullModule.forRootAsync` connects via `REDIS_HOST`/`REDIS_PORT` using the configured `BULLMQ_PREFIX`.
- `VideosModule` compiles cleanly in NestJS DI container.

---

### SI-03.6 — Upload Initiation (Auto-Draft), Batch Presigned Part URLs & Resumable Part Listing

**Description:** Implement multipart upload initiation (auto-creating the video as `draft`), batch presigned part URL signing, and uploaded part listing for resumability.

**Route:** `POST /videos/uploads`, `POST /videos/uploads/:videoId/part-urls`, `GET /videos/uploads/:videoId/parts`

**Technical actions:**
1. Create `initiate-upload.dto.ts`, `sign-part-urls.dto.ts` (zero `@ApiProperty` on request DTOs), and `upload-response.dto.ts` (explicit `@ApiProperty` on response DTOs).
2. Implement `VideoUploadsService` methods `calculatePartLayout`, `initiateUpload` (validating MIME + 10 GiB limit, `SAVEPOINT` retry on `short_code` collision, compensating S3 abort on DB failure), `getPartUploadUrls` (ownership + `draft` check + part bounds), and `listUploadedParts` (per `phase-03-videos/TD-03`, `TD-05`, `TD-08`).
3. Create `src/videos/videos.controller.ts` with protected Swagger-annotated upload endpoints and `@Throttle({ default: { limit: 120, ttl: 60000 } })` on `part-urls`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` | Unit | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` (real DB + MinIO) | Integration | `src/videos/video-uploads.service.integration-spec.ts` |
| Upload endpoints HTTP contract | E2E | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.5

**Acceptance criteria:**
- `POST /videos/uploads` returns `201` with `status: "draft"`, 11-char `short_code`, `upload_id`, `part_size`, and `total_parts`, persisting the draft row in PostgreSQL.
- Files exceeding `10 GiB` return `400 VIDEO_FILE_TOO_LARGE`; unsupported MIME types return `400 UNSUPPORTED_VIDEO_FORMAT`.
- `POST /videos/uploads/:videoId/part-urls` returns `200` with presigned URLs for valid part numbers (`403` for non-owner, `409` if not `draft`, `400` for out-of-range part number).
- `GET /videos/uploads/:videoId/parts` returns parts actually PUT directly to MinIO with matching ETags and sizes.
- Unauthenticated requests return `401`.

---

### SI-03.7 — Upload Completion (Enqueue Processing), Abort & Owner Upload Status

**Description:** Complete multipart uploads (verifying assembled object via `HeadObject`, moving video to `processing`, and enqueueing the BullMQ job), abort draft uploads, and expose owner upload status.

**Route:** `POST /videos/uploads/:videoId/complete`, `DELETE /videos/uploads/:videoId`, `GET /videos/uploads/:videoId`

**Technical actions:**
1. Create `src/videos/dto/complete-upload.dto.ts`.
2. Add `completeUpload`, `abortUpload`, and `getUploadStatus` to `VideoUploadsService` (per `phase-03-videos/TD-01`, `TD-03`, `TD-07`).
3. Register the 3 routes in `VideosController` (before `:shortCode` routes) with Swagger decorators and `@ApiBearerAuth('access-token')`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoUploadsService` completion/abort/status | Unit | `src/videos/video-uploads.service.spec.ts` |
| `VideoUploadsService` (real DB + MinIO + Redis) | Integration | `src/videos/video-uploads.service.integration-spec.ts` |
| Completion/abort/status HTTP contract | E2E | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.6

**Acceptance criteria:**
- `POST /videos/uploads/:videoId/complete` merges S3 parts, verifies size via `HeadObject`, updates `status = 'processing'` with `upload_id = null`, enqueues `process-video` (`attempts: 3`, exponential backoff `2000ms`), and returns `200`.
- `DELETE /videos/uploads/:videoId` aborts the multipart upload in MinIO, deletes the draft row, and returns `204`.
- `GET /videos/uploads/:videoId` returns current status, `processing_error` (if failed), `duration`, `metadata`, and URLs for the owner across all states (`403` for non-owner).

---

### SI-03.8 — FFmpeg / FFprobe Media Processor Service

**Description:** Implement `MediaProcessorService` using native `child_process.execFile` to extract duration/metadata via `ffprobe` and generate a JPEG thumbnail via `ffmpeg`.

**Technical actions:**
1. Implement `src/videos/media-processor.service.ts` with `InvalidMediaError`, `extractMetadata(inputUrl)`, and `generateThumbnail(inputUrl, durationSeconds, videoId)` (scaled via `scale='min(1280,iw)':-2`, `-q:v 2`, JPEG SOI validation, guaranteed temp-file cleanup in `finally`) (per `phase-03-videos/TD-04`, `TD-08`).
2. Export `MediaProcessorService` from `VideosModule` for reuse by `WorkerModule`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaProcessorService` parsing/logic | Unit | `src/videos/media-processor.service.spec.ts` |
| `MediaProcessorService` (real FFmpeg/ffprobe) | Integration | `src/videos/media-processor.service.integration-spec.ts` |

**Dependencies:** SI-03.1

**Acceptance criteria:**
- `extractMetadata` parses duration, width, height, video codec, audio codec, bitrate, fps, and format from real MP4 input.
- `generateThumbnail` returns a valid JPEG buffer starting with `0xFF 0xD8` and removes its temporary file even on error.
- Inputs lacking a video stream, with non-positive duration, or containing corrupt data throw `InvalidMediaError`.

---

### SI-03.9 — Dedicated Video Worker (`video-worker` Container)

**Description:** Create the standalone NestJS worker application (`WorkerModule` + `src/worker.ts`) and BullMQ processor that probes videos, uploads thumbnails, and transitions video status to `ready` or `failed`.

**Technical actions:**
1. Implement `src/worker/video-processing.processor.ts` (`@Processor(VIDEO_PROCESSING_QUEUE)` extending `WorkerHost`) with idempotent handling, internal presigned GET reads, thumbnail upload to `thumbnails/{videoId}/thumb.jpg`, `InvalidMediaError` → `UnrecoverableError`, and `@OnWorkerEvent('failed')` terminal failure persistence (per `phase-03-videos/TD-04`, `TD-07`).
2. Create `src/worker/worker.module.ts` and `src/worker.ts` (`NestFactory.createApplicationContext(WorkerModule)` + `enableShutdownHooks()`).
3. Start the full Docker Compose stack including `video-worker` and confirm clean worker startup logs.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProcessor` branching/retries | Unit | `src/worker/video-processing.processor.spec.ts` |
| `VideoProcessingProcessor` (real DB + MinIO + FFmpeg) | Integration | `src/worker/video-processing.processor.integration-spec.ts` |
| `WorkerModule` | Unit (DI) | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.5, SI-03.8

**Acceptance criteria:**
- Processing a valid MP4 updates the video row to `status = 'ready'` with `duration`, `metadata`, `thumbnail_key`, `processed_at`, and stores a valid JPEG thumbnail in MinIO.
- Re-running a job for an already `ready` or deleted video exits idempotently without error.
- Corrupt media throws `UnrecoverableError` and immediately updates the video row to `status = 'failed'` with `processing_error`.
- Transient errors do not flip status to `failed` until `job.attemptsMade >= attempts`.
- `video-worker` container stays running and healthy in `docker compose ps`.

---

### SI-03.10 — Public Video Info, Progressive Streaming (`206`), Download & Thumbnail

**Description:** Add `VideosService` and `@Public()` controller routes serving video metadata, progressive HTTP Range streaming (`206 Partial Content`), attachment downloads, and JPEG thumbnails.

**Route:** `GET /videos/:shortCode`, `GET /videos/:shortCode/stream`, `GET /videos/:shortCode/download`, `GET /videos/:shortCode/thumbnail`

**Technical actions:**
1. Create `src/videos/dto/video-response.dto.ts` with explicit `@ApiProperty` annotations.
2. Implement `src/videos/videos.service.ts` with `getPublicVideoByShortCode`, `prepareStream` (`206`/`200`/`416`, bounded 5 MiB open-ended chunks), `prepareDownload` (sanitized `Content-Disposition: attachment`), and `prepareThumbnail` (`image/jpeg`) (per `phase-03-videos/TD-06`).
3. Register the 4 `@Public()` routes AFTER `uploads/...` routes in `VideosController`, applying `@SkipThrottle()` on stream/download/thumbnail and piping S3 streams with `res.on('close', () => stream.destroy())`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit | `src/videos/videos.service.spec.ts` |
| `VideosService` (real DB + MinIO) | Integration | `src/videos/videos.service.integration-spec.ts` |
| Public video/stream/download/thumbnail HTTP contract | E2E | `test/videos.e2e-spec.ts` |

**Dependencies:** SI-03.2, SI-03.3, SI-03.4, SI-03.7

**Acceptance criteria:**
- Anonymous `GET /videos/:shortCode` returns `200` with unique URL, channel info, duration, metadata, and media URLs (`404` if missing, `409 VIDEO_NOT_READY` if not `ready`).
- `GET /videos/:shortCode/stream` returns `206 Partial Content` with exact `Content-Range` and `Accept-Ranges: bytes` for valid byte ranges, `416` for invalid ranges, and `200` without `Range`.
- `GET /videos/:shortCode/download` streams the complete file with `Content-Disposition: attachment`.
- `GET /videos/:shortCode/thumbnail` streams `image/jpeg` thumbnail bytes.

---

### SI-03.11 — Full Async Pipeline E2E Verification & OpenAPI Export

**Description:** Verify the complete real-world pipeline end-to-end against live Docker services (including the running `video-worker` container) and export/validate the updated OpenAPI specification.

**Technical actions:**
1. Add full-cycle E2E tests in `test/videos.e2e-spec.ts`: register/login → initiate draft → direct HTTP `PUT` of real FFmpeg-generated MP4 to MinIO presigned URL → verify `GET /parts` resume check → complete → poll until live `video-worker` marks `ready` → anonymous metadata/stream `206`/download/thumbnail (`FF D8 FF`) + corrupt file upload transitioning to `failed`.
2. Run `npm run openapi:export` and confirm `src/openapi-export.integration-spec.ts` passes with all 9 Phase 03 endpoints documented.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Full async upload → worker → stream/download cycle | E2E | `test/videos.e2e-spec.ts` |
| OpenAPI export validity | Integration | `src/openapi-export.integration-spec.ts` |

**Dependencies:** SI-03.9, SI-03.10

**Acceptance criteria:**
- End-to-end test passes with the live `video-worker` container consuming from Redis and processing real video bytes in MinIO.
- Corrupt file upload transitions from `processing` to `failed` with non-empty `processing_error`.
- `openapi.json` exports cleanly containing all Phase 03 endpoints, security markers, and `ApiErrorEnvelope` references.

---

### SI-03.12 — Documentation Sync, Final DoD & Git Flow Merge to `dev`

**Description:** Update project documentation (`software-arch.mermaid`, `CLAUDE.md`, `GEMINI.md`, `nestjs-project/CLAUDE.md`, `nestjs-project/GEMINI.md`, `progress.md`) to match the real implementation, verify the complete Definition of Done, and merge `feature/phase-03-videos` into `dev`.

**Technical actions:**
1. Update `docs/diagrams/software-arch.mermaid` replacing `TBD` with `BullMQ / Redis`.
2. Update root and `nestjs-project/` `CLAUDE.md` and `GEMINI.md` files with the real modules, endpoints, services (`minio`, `redis`, `video-worker`), env vars, and readiness checks.
3. Finalize `docs/phases/phase-03-videos/progress.md` (`Status: completed`, `SIs: 12/12 completed`).
4. Run full Definition of Done checks inside `nestjs-api` and merge `feature/phase-03-videos` into `dev` (`--no-ff`), leaving `main` untouched.

**Tests:** _(empty — full test suite, type-check, lint, and build verification gate)_

**Dependencies:** SI-03.11

**Acceptance criteria:**
- Documentation cites only files, services, env vars, and endpoints that exist in the codebase.
- `npm test -- --runInBand`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, and `npm run openapi:export` all pass with exit code 0.
- Git history shows clean commits on `feature/phase-03-videos` merged into `dev`, with zero commits directly on `main`.

---

## Technical Specifications

### Data Model

#### `Video` (`videos` table)

| Field/Column | Type | Constraints | Notes |
|--------------|------|-------------|-------|
| `id` | `uuid` | PK, default `uuid_generate_v4()` | Internal identifier |
| `channel_id` | `uuid` | NOT NULL, FK → `channels(id)` `ON DELETE CASCADE` | Owning channel |
| `title` | `varchar(255)` | NOT NULL | Initial video title |
| `short_code` | `varchar(16)` | NOT NULL, UNIQUE | 11-char URL-safe unique slug (`[A-Za-z0-9_-]{11}`) |
| `status` | `video_status_enum` | NOT NULL, default `'draft'` | `'draft' \| 'processing' \| 'ready' \| 'failed'` |
| `storage_key` | `varchar(512)` | NOT NULL | `videos/{id}/original.{ext}` |
| `thumbnail_key` | `varchar(512)` | NULL | `thumbnails/{id}/thumb.jpg` |
| `upload_id` | `varchar(512)` | NULL | Active S3 multipart upload ID (cleared on completion) |
| `original_filename` | `varchar(255)` | NOT NULL | Original uploaded filename |
| `mime_type` | `varchar(100)` | NOT NULL | Validated video MIME type |
| `file_size` | `bigint` | NOT NULL | File size in bytes (up to 10 GiB = `10737418240`) |
| `duration` | `double precision` | NULL | Duration in seconds (populated by worker) |
| `metadata` | `jsonb` | NULL | `{ width, height, codec, audio_codec, bitrate, fps, format }` |
| `processing_error` | `text` | NULL | Truncated terminal error message if `status = 'failed'` |
| `processed_at` | `timestamp` | NULL | Completion timestamp when `status = 'ready'` |
| `created_at` | `timestamp` | NOT NULL, default `now()` | `@CreateDateColumn()` |
| `updated_at` | `timestamp` | NOT NULL, default `now()` | `@UpdateDateColumn()` |

**Relations:**
- `Video.channel` — `@ManyToOne(() => Channel, (channel) => channel.videos, { onDelete: 'CASCADE' })` + `@JoinColumn({ name: 'channel_id' })`
- `Channel.videos` — `@OneToMany(() => Video, (video) => video.channel)`

**Indexes:**
- `PK` on `id`
- `UQ` on `short_code`
- `IDX_videos_channel_id` on `channel_id`
- `IDX_videos_status` on `status`

---

### API Contracts

#### `POST /videos/uploads` (SI-03.6)

**Request headers:** `Authorization: Bearer <access_token>`

**Request body:**
```json
{
  "title": "My Video",
  "filename": "demo.mp4",
  "content_type": "video/mp4",
  "file_size": 104857600
}
```

**Response 201:**
```json
{
  "video_id": "uuid",
  "short_code": "aB3_dE9-xYz",
  "status": "draft",
  "title": "My Video",
  "upload_id": "s3-multipart-upload-id",
  "part_size": 10485760,
  "total_parts": 10,
  "expires_in": 3600
}
```

**Error responses:** `400 VALIDATION_ERROR`, `400 VIDEO_FILE_TOO_LARGE`, `400 UNSUPPORTED_VIDEO_FORMAT`, `401 UNAUTHORIZED`, `429`, `502 STORAGE_OPERATION_FAILED`

---

#### `POST /videos/uploads/:videoId/part-urls` (SI-03.6)

**Request headers:** `Authorization: Bearer <access_token>`

**Request body:**
```json
{
  "part_numbers": [1, 2, 3]
}
```

**Response 200:**
```json
{
  "video_id": "uuid",
  "upload_id": "s3-multipart-upload-id",
  "expires_in": 3600,
  "parts": [
    { "part_number": 1, "url": "http://minio:9000/streamtube-videos/..." }
  ]
}
```

**Error responses:** `400 VALIDATION_ERROR`, `400 VIDEO_UPLOAD_PART_INVALID`, `401 UNAUTHORIZED`, `403 VIDEO_UPLOAD_NOT_OWNED`, `404 VIDEO_NOT_FOUND`, `409 VIDEO_UPLOAD_INVALID_STATE`, `429` (limit 120/60s)

---

#### `GET /videos/uploads/:videoId/parts` (SI-03.6)

**Request headers:** `Authorization: Bearer <access_token>`

**Response 200:**
```json
{
  "video_id": "uuid",
  "upload_id": "s3-multipart-upload-id",
  "part_size": 10485760,
  "total_parts": 10,
  "uploaded_parts": [
    { "part_number": 1, "etag": "\"d41d8cd98f00b204e9800998ecf8427e\"", "size": 10485760 }
  ]
}
```

**Error responses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 VIDEO_UPLOAD_NOT_OWNED`, `404 VIDEO_NOT_FOUND`, `409 VIDEO_UPLOAD_INVALID_STATE`, `502 STORAGE_OPERATION_FAILED`

---

#### `POST /videos/uploads/:videoId/complete` (SI-03.7)

**Request headers:** `Authorization: Bearer <access_token>`

**Request body:**
```json
{
  "parts": [
    { "part_number": 1, "etag": "\"d41d8cd98f00b204e9800998ecf8427e\"" }
  ]
}
```

**Response 200:**
```json
{
  "video_id": "uuid",
  "short_code": "aB3_dE9-xYz",
  "status": "processing",
  "file_size": 104857600
}
```

**Error responses:** `400 VALIDATION_ERROR`, `400 VIDEO_FILE_TOO_LARGE`, `401 UNAUTHORIZED`, `403 VIDEO_UPLOAD_NOT_OWNED`, `404 VIDEO_NOT_FOUND`, `409 VIDEO_UPLOAD_INVALID_STATE`, `502 STORAGE_OPERATION_FAILED`

---

#### `DELETE /videos/uploads/:videoId` (SI-03.7)

**Request headers:** `Authorization: Bearer <access_token>`

**Response 204:** No content.

**Error responses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 VIDEO_UPLOAD_NOT_OWNED`, `404 VIDEO_NOT_FOUND`, `409 VIDEO_UPLOAD_INVALID_STATE`, `502 STORAGE_OPERATION_FAILED`

---

#### `GET /videos/uploads/:videoId` (SI-03.7)

**Request headers:** `Authorization: Bearer <access_token>`

**Response 200:**
```json
{
  "id": "uuid",
  "short_code": "aB3_dE9-xYz",
  "title": "My Video",
  "status": "ready",
  "file_size": 104857600,
  "mime_type": "video/mp4",
  "duration": 120.5,
  "metadata": {
    "width": 1280,
    "height": 720,
    "codec": "h264",
    "audio_codec": "aac",
    "bitrate": 2500000,
    "fps": 30,
    "format": "mov,mp4,m4a,3gp,3g2,mj2"
  },
  "processing_error": null,
  "stream_url": "/videos/aB3_dE9-xYz/stream",
  "download_url": "/videos/aB3_dE9-xYz/download",
  "thumbnail_url": "/videos/aB3_dE9-xYz/thumbnail",
  "created_at": "2026-12-26T12:00:00.000Z",
  "processed_at": "2026-12-26T12:00:05.000Z"
}
```

**Error responses:** `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `403 VIDEO_UPLOAD_NOT_OWNED`, `404 VIDEO_NOT_FOUND`

---

#### `GET /videos/:shortCode` (SI-03.10)

**Response 200:**
```json
{
  "short_code": "aB3_dE9-xYz",
  "url": "/videos/aB3_dE9-xYz",
  "title": "My Video",
  "status": "ready",
  "file_size": 104857600,
  "mime_type": "video/mp4",
  "duration": 120.5,
  "metadata": {
    "width": 1280,
    "height": 720,
    "codec": "h264",
    "audio_codec": "aac",
    "bitrate": 2500000,
    "fps": 30,
    "format": "mov,mp4,m4a,3gp,3g2,mj2"
  },
  "stream_url": "/videos/aB3_dE9-xYz/stream",
  "download_url": "/videos/aB3_dE9-xYz/download",
  "thumbnail_url": "/videos/aB3_dE9-xYz/thumbnail",
  "channel": { "id": "uuid", "name": "john", "nickname": "john" },
  "created_at": "2026-12-26T12:00:00.000Z",
  "processed_at": "2026-12-26T12:00:05.000Z"
}
```

**Error responses:** `404 VIDEO_NOT_FOUND`, `409 VIDEO_NOT_READY`

---

#### `GET /videos/:shortCode/stream` (SI-03.10)

**Request headers:** Optional `Range: bytes=<start>-<end>` (or `bytes=<start>-` / `bytes=-<suffix>`)

**Response 206 (with Range) / 200 (without Range):** Binary video stream with `Content-Type`, `Content-Length`, `Accept-Ranges: bytes`, `Cache-Control: public, max-age=3600`, and `Content-Range` (on `206`).

**Error responses:** `404 VIDEO_NOT_FOUND`, `409 VIDEO_NOT_READY`, `416 RANGE_NOT_SATISFIABLE`

---

#### `GET /videos/:shortCode/download` (SI-03.10)

**Response 200:** Binary video stream with `Content-Type`, `Content-Length`, and `Content-Disposition: attachment; filename="<sanitized>"`.

**Error responses:** `404 VIDEO_NOT_FOUND`, `409 VIDEO_NOT_READY`

---

#### `GET /videos/:shortCode/thumbnail` (SI-03.10)

**Response 200:** Binary JPEG stream with `Content-Type: image/jpeg` and `Cache-Control: public, max-age=86400`.

**Error responses:** `404 VIDEO_NOT_FOUND`, `409 VIDEO_NOT_READY`

---

### Authorization Matrix

| Endpoint | Public / Anonymous | Authenticated | Owner / Notes |
|----------|--------------------|---------------|---------------|
| `POST /videos/uploads` | Denied (`401`) | Allowed | Creates draft owned by caller's channel |
| `POST /videos/uploads/:videoId/part-urls` | Denied (`401`) | Owner only (`403` otherwise) | Requires `status = 'draft'`; throttle 120/60s |
| `GET /videos/uploads/:videoId/parts` | Denied (`401`) | Owner only (`403` otherwise) | Requires `status = 'draft'` |
| `POST /videos/uploads/:videoId/complete` | Denied (`401`) | Owner only (`403` otherwise) | Requires `status = 'draft'` |
| `DELETE /videos/uploads/:videoId` | Denied (`401`) | Owner only (`403` otherwise) | Requires `status = 'draft'` |
| `GET /videos/uploads/:videoId` | Denied (`401`) | Owner only (`403` otherwise) | Any status (`draft`/`processing`/`ready`/`failed`) |
| `GET /videos/:shortCode` | Allowed (`@Public()`) | Allowed | Only when `status = 'ready'` (`409` otherwise) |
| `GET /videos/:shortCode/stream` | Allowed (`@Public()`) | Allowed | Only when `status = 'ready'`; `@SkipThrottle()` |
| `GET /videos/:shortCode/download` | Allowed (`@Public()`) | Allowed | Only when `status = 'ready'`; `@SkipThrottle()` |
| `GET /videos/:shortCode/thumbnail` | Allowed (`@Public()`) | Allowed | Only when `status = 'ready'` & `thumbnail_key` set; `@SkipThrottle()` |

---

### Error Catalog

Inherits the standard Phase 02 envelope: `{ statusCode, error, message }`.

| Code / `errorCode` | HTTP | Message | Trigger |
|--------------------|------|---------|---------|
| `VIDEO_NOT_FOUND` | 404 | `Video not found` | Unknown `videoId` or `shortCode` |
| `VIDEO_NOT_READY` | 409 | `Video is not ready for playback` | Public access to video whose status is not `ready` |
| `VIDEO_UPLOAD_INVALID_STATE` | 409 | `Video upload is not in a valid state for this operation` | Signing parts, listing parts, completing, or aborting a non-`draft` video |
| `VIDEO_UPLOAD_NOT_OWNED` | 403 | `You do not have permission to access this video upload` | Authenticated user does not own the video's channel |
| `VIDEO_FILE_TOO_LARGE` | 400 | `Video file exceeds maximum allowed size` | Declared or assembled size > `VIDEO_MAX_FILE_SIZE_BYTES` (10 GiB) |
| `UNSUPPORTED_VIDEO_FORMAT` | 400 | `Unsupported video format` | MIME type not in `ALLOWED_VIDEO_MIME_TYPES` |
| `VIDEO_UPLOAD_PART_INVALID` | 400 | `One or more upload part numbers are invalid` | Part number `< 1` or `> total_parts` |
| `RANGE_NOT_SATISFIABLE` | 416 | `Requested byte range is not satisfiable` | Invalid, reversed, multi-range, or out-of-bounds `Range` header |
| `STORAGE_OPERATION_FAILED` | 502 | `Object storage operation failed` | Underlying S3/MinIO failure during multipart/object operation |

---

### Events/Messages

#### `process-video` (Queue: `video-processing`)

**Payload:**
```json
{
  "videoId": "uuid",
  "storageKey": "videos/{videoId}/original.mp4",
  "mimeType": "video/mp4"
}
```

**Producer:** `VideoUploadsService.completeUpload` (`@InjectQueue('video-processing')`)

**Consumer:** `VideoProcessingProcessor` (`@Processor('video-processing')` inside standalone `video-worker` container)

**Trigger:** Emitted immediately after S3 `CompleteMultipartUpload` + `HeadObject` succeed and `videos.status` transitions from `draft` to `processing`.

**Delivery semantics:** At-least-once delivery via BullMQ/Redis (`prefix: BULLMQ_PREFIX`, deterministic `jobId: process-${videoId}`). Consumer is idempotent (skips missing or already-`ready` videos). Retries up to **3 attempts** with exponential backoff (`2000ms` base delay). `InvalidMediaError` raises `UnrecoverableError` to stop retries immediately. `@OnWorkerEvent('failed')` writes `status = 'failed'` and truncated `processing_error` only on terminal failure (`err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1)`).

---

## Dependency Map

```text
SI-03.1 (Infra/Deps/Config)
├── SI-03.2 (StorageModule)
├── SI-03.3 (Video Entity & Migration)
└── SI-03.8 (MediaProcessorService)

SI-03.4 (Utils & Exceptions) ──┐
SI-03.2 + SI-03.3 ─────────────┴──► SI-03.5 (Queue/Channels/VideosModule)
                                      ├── SI-03.6 (Upload Init / Part URLs / List Parts)
                                      │     └── SI-03.7 (Complete / Abort / Status)
                                      │           └── SI-03.10 (Public Info / Stream / Download / Thumb)
                                      └── SI-03.9 (WorkerModule & video-worker)  [+ SI-03.8]

SI-03.9 + SI-03.10 ──► SI-03.11 (Full Async E2E & OpenAPI Export)
                         └── SI-03.12 (Docs Sync, DoD & Merge to dev)
```

Linearized implementation order:
`SI-03.1 → SI-03.2 → SI-03.3 → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8 → SI-03.9 → SI-03.10 → SI-03.11 → SI-03.12`

---

## Deliverables

- [ ] `docs/decisions/technical-decisions-phase-03-videos.md` complete with TD-01..TD-08
- [ ] `docs/phases/phase-03-videos/` complete (`context.md`, `validation.md` clean, `library-refs.md`, `phase-03-videos.md`, `progress.md`)
- [ ] Infrastructure services (`minio`, `minio-init`, `redis`, `video-worker`) running cleanly via `docker compose up -d --build`
- [ ] `CreateVideos` migration generated and applied cleanly (`videos` table linked to `channels`)
- [ ] Resumable S3 presigned multipart upload up to 10 GiB with auto-`draft` registration
- [ ] Automatic background FFmpeg metadata extraction and JPEG thumbnail generation
- [ ] Unique 11-char `short_code` URL per video
- [ ] Progressive HTTP Range streaming (`206 Partial Content`), download (`attachment`), and thumbnail endpoints
- [ ] Full unit + integration + E2E test suites passing (`npm test -- --runInBand` & `npm run test:e2e`)
- [ ] `npx tsc --noEmit` exits 0, `npm run lint` passes, `npm run build` passes, `npm run openapi:export` passes
- [ ] `CLAUDE.md`, `GEMINI.md`, `nestjs-project/CLAUDE.md`, `nestjs-project/GEMINI.md`, and `software-arch.mermaid` updated
- [ ] All work merged from `feature/phase-03-videos` into `dev` (no direct commits on `main`)

### Verification Commands (run inside `nestjs-api`)

```bash
docker compose -f nestjs-project/compose.yaml ps
docker compose -f nestjs-project/compose.yaml exec -T db pg_isready -U streamtube
docker compose -f nestjs-project/compose.yaml exec -T redis redis-cli ping
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm run migration:run
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm test -- --runInBand
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm run test:e2e
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npx tsc --noEmit
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm run lint
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm run build
docker compose -f nestjs-project/compose.yaml exec -T nestjs-api npm run openapi:export
```
