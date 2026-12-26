# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Dependencies, Configuration Namespaces, Dockerfiles & Docker Compose
- **Status:** completed
- **Tests:** no tests — verified via `docker compose ps`, `pg_isready`, `redis-cli ping` (`PONG`), `ffmpeg -version` (5.1.9), and `npx tsc --noEmit`
- **Observations:**
  - `minio/minio:latest` returned `pull access denied` (removed from Docker Hub); switched to publicly accessible drop-in mirrors `pgsty/minio:latest` and `pgsty/mc:latest` in `compose.yaml`.
  - Installed `@aws-sdk/client-s3@^3.1197.0`, `@aws-sdk/s3-request-presigner@^3.1197.0`, `@nestjs/bullmq@^11.0.5`, `bullmq@^5.81.6`, and `ioredis@^5.11.1` (downgraded `@nestjs/bullmq` from ESM-only v12 to NestJS 11 compatible CJS v11; added `ioredis` required by BullMQ). Updated `library-refs.md` with exact installed versions.

### SI-03.2 — Object Storage Module (`src/storage/`)
- **Status:** completed
- **Tests:** passing (`storage.service.spec.ts`, `storage.service.integration-spec.ts` against real MinIO, `storage.module.spec.ts`)
- **Observations:** Dual `S3Client` (`internalClient` + `presignClient`) with `forcePathStyle: true` and `WHEN_REQUIRED` checksums verified with real HTTP `PUT` presigned uploads to MinIO.

### SI-03.3 — Video Entity, Channel Relation & TypeORM Migration
- **Status:** completed
- **Tests:** passing (`video.entity.integration-spec.ts`, `migrations.integration-spec.ts`)
- **Observations:**
  - Generated migration `1798296357125-CreateVideos.ts` via TypeORM CLI and applied all 3 migrations cleanly on a fresh DB schema.
  - Fixed pre-existing bug in `migrations.integration-spec.ts`: dropped `video_status_enum` and `verification_tokens_type_enum` in `beforeAll` and wrapped `dataSource.runMigrations()` in `try/finally` before `dataSource.destroy()`.
  - Added `Video` entity to `ALL_ENTITIES` in existing integration and module specs referencing `Channel` (`@OneToMany`). Updated `cleanAllTables()` to delete `"videos"` before `"channels"`.

### SI-03.4 — Utilities (`short_code`, HTTP `Range` Parser) & Video Domain Exceptions
- **Status:** completed
- **Tests:** passing (`short-code.util.spec.ts`, `range-parser.util.spec.ts`)
- **Observations:** Implemented 11-char zero-bias cryptographic `generateShortCode`, `parseHttpRange` (bounded/open-ended/suffix), and all 9 `DomainException` subclasses matching the Error Catalog.

### SI-03.5 — Queue Infrastructure, `ChannelsService.findByUserId` & `VideosModule` Wiring
- **Status:** completed
- **Tests:** passing (`channels.service.integration-spec.ts`, `videos.module.spec.ts`)
- **Observations:** Updated `videos.module.spec.ts` to mirror `channels.module.spec.ts` (`TypeOrmModule.forRoot` + isolated `BullModule.forRoot`).

### SI-03.6 — Upload Initiation (Auto-Draft), Batch Presigned Part URLs & Resumable Part Listing
- **Status:** completed
- **Tests:** passing (`video-uploads.service.spec.ts`, `video-uploads.service.integration-spec.ts`, `test/videos.e2e-spec.ts`)
- **Observations:** Verified `draft` auto-registration, 10 GiB limit, MIME allowlist, `SAVEPOINT` retry on `short_code` collisions, compensating S3 abort on DB failure, batch part URL signing (`@Throttle` 120/60s), and real S3 `ListParts` resumability.

### SI-03.7 — Upload Completion (Enqueue Processing), Abort & Owner Upload Status
- **Status:** completed
- **Tests:** passing (`video-uploads.service.spec.ts`, `video-uploads.service.integration-spec.ts`, `test/videos.e2e-spec.ts`)
- **Observations:** Used isolated `BULLMQ_PREFIX` in `video-uploads.service.integration-spec.ts` so producer tests assert waiting Redis jobs without racing the live `video-worker` container.

### SI-03.8 — FFmpeg / FFprobe Media Processor Service
- **Status:** completed
- **Tests:** passing (`media-processor.service.spec.ts`, `media-processor.service.integration-spec.ts` with real `ffmpeg`/`ffprobe`)
- **Observations:** Verified metadata extraction, JPEG SOI validation (`0xFF 0xD8`), temp-file cleanup, and `InvalidMediaError` on corrupt inputs.

### SI-03.9 — Dedicated Video Worker (`video-worker` Container)
- **Status:** completed
- **Tests:** passing (`video-processing.processor.spec.ts`, `video-processing.processor.integration-spec.ts`, `worker.module.spec.ts`)
- **Observations:** Confirmed `video-worker` container running cleanly and logging `Video worker listening on queue "video-processing" (prefix="streamtube")`. Verified `InvalidMediaError` wraps into `UnrecoverableError` and immediately marks `failed`.

### SI-03.10 — Public Video Info, Progressive Streaming (`206`), Download & Thumbnail
- **Status:** completed
- **Tests:** passing (`videos.service.spec.ts`, `videos.service.integration-spec.ts`, `test/videos.e2e-spec.ts`)
- **Observations:** Added defensive `payload.stream.on('error', ...)` handlers in `VideosController` and `@SkipThrottle()` on stream/download/thumbnail routes. Fixed `ApiErrorEnvelope` import path to `../common/openapi/api-error-envelope.dto`.

### SI-03.11 — Full Async Pipeline E2E Verification & OpenAPI Export
- **Status:** completed
- **Tests:** 39/39 unit+integration suites (220/220 tests) passing; 4/4 E2E suites (57/57 tests) passing; `openapi-export.integration-spec.ts` passing; `npm run openapi:export` exits 0
- **Observations:** Fixed `GET /auth/confirm-email` expected status (`204`) in `test/videos.e2e-spec.ts`. Added `--runInBand` to `test` and `test:e2e` scripts in `package.json` so bare `npm test` / `npm run test:e2e` never race on the shared PostgreSQL database.

### SI-03.12 — Documentation Sync, Final DoD & Git Flow Merge to `dev`
- **Status:** completed
- **Tests:** Full verification gate passing (`npm test`, `npm run test:e2e`, `npx tsc --noEmit`, `npm run lint`, `npm run build`, `npm run openapi:export` — all exit code 0)
- **Observations:** Updated `docs/diagrams/software-arch.mermaid` (`TBD` → `BullMQ / Redis`), `CLAUDE.md`, `GEMINI.md`, `nestjs-project/CLAUDE.md`, `nestjs-project/GEMINI.md`, and `library-refs.md`. Ported AI foundation to Antigravity conventions (`.agents/`, `GEMINI.md`). Resolved pre-existing ESLint errors via strict typing in `channels.service.ts` and `create-test-data-source.ts`, unused variable/import cleanup, and a test-only override in `eslint.config.mjs`. Silenced expected error logs in negative-path video/storage/worker tests.
