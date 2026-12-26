---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-26
scope_description: "Backend foundation for large video uploads (up to 10GB), S3/MinIO object storage, BullMQ/Redis async job queue, dedicated FFmpeg video worker, unique short URLs, progressive HTTP Range streaming, download, and video processing lifecycle."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — delivers object storage adapter (`StorageModule`), message queue and dedicated FFmpeg worker infrastructure (`WorkerModule` / `video-worker`), `VideosModule` (resumable multipart upload, auto-draft creation, status lifecycle, progressive streaming, download, thumbnail), database migration (`CreateVideos`), and automated tests.
- `next-frontend/` — deferred; video upload and watch screens are out of scope for Phase 03 (per challenge scope and `docs/project-plan.md` Fase 05). No open decision in this document.

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** Video processing (metadata probing and thumbnail extraction via FFmpeg) is CPU- and I/O-intensive and must execute asynchronously off the API request lifecycle. `docs/diagrams/software-arch.mermaid` explicitly marks the Message Queue container technology as `TBD`. The queue must support retries with exponential backoff, unrecoverable failure detection, persistence across restarts, clean NestJS integration, and real Docker-based integration testing.

**Options:**

### Option A: BullMQ + Redis (`redis:7-alpine`) via `@nestjs/bullmq`
- Official NestJS queue integration backed by Redis with AOF persistence (`--appendonly yes`). Provides `Queue`, `WorkerHost`, `@Processor`, `@OnWorkerEvent`, built-in exponential backoff retries, `UnrecoverableError`, job deduplication by `jobId`, and queue inspection APIs (`queue.getJobs()`).
- **Pros:** First-class NestJS 11 integration (`@nestjs/bullmq`), minimal container footprint (`redis:7-alpine` ~30MB), native support for retries/backoff/`UnrecoverableError`, straightforward integration testing with real Redis via `prefix` isolation, widely adopted in the Node.js/NestJS ecosystem.
- **Cons:** Adds Redis as a new infrastructure service in `compose.yaml`. Queue durability depends on Redis AOF/RDB configuration rather than a dedicated message broker protocol.

### Option B: RabbitMQ (`rabbitmq:3-management-alpine`) via AMQP / `@nestjs/microservices`
- Mature AMQP 0-9-1 broker with exchanges, routing keys, dead-letter exchanges (DLX), and a built-in management UI.
- **Pros:** Strong delivery guarantees, rich routing topologies (fanout/topic/direct), native dead-letter queues, battle-tested for polyglot microservice architectures.
- **Cons:** Heavier container footprint and startup time, more boilerplate for retries/exponential backoff (requires custom DLX + TTL retry queues), higher complexity than needed for a single Node.js/FFmpeg worker queue.

### Option C: PostgreSQL-backed queue (`pg-boss`)
- Reuses the existing PostgreSQL 17 instance with `SKIP LOCKED` semantics to store and claim background jobs.
- **Pros:** Zero new infrastructure containers; transactional job enqueue alongside DB updates.
- **Cons:** Couples high-frequency worker polling to the primary OLTP database, lacks an official NestJS integration module, and diverges from `docs/diagrams/software-arch.mermaid` which models a dedicated Message Queue container.

**Recommendation:** **Option A (BullMQ + Redis)** — Matches the C4 container diagram, offers official NestJS 11 support via `@nestjs/bullmq`, keeps Docker resource usage minimal, handles retries and unrecoverable failures out of the box, and aligns with the BullMQ testing pattern already sketched in `testing-guide-nestjs-project/references/external-systems.md`.

**Decision:** A (BullMQ + Redis)

**Libraries:** `@nestjs/bullmq`, `bullmq`

---

## TD-02: Object Storage SDK, Bucket Layout & Dual-Endpoint Presigning

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Object storage is already constrained by the architecture (`docs/diagrams/software-arch.mermaid` specifies S3 or MinIO). Locally, MinIO runs inside Docker with the S3-compatible API; production swaps endpoints/credentials for AWS S3. Because clients upload/access via a reachable endpoint while containers talk via Docker service DNS (`http://minio:9000`), presigned URL hostnames must remain valid for SigV4 signatures.

**Options:**

### Option A: AWS SDK v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) with single private bucket & dual `S3Client`
- Single private bucket (`streamtube-videos`) created idempotently by `minio-init` (`minio/mc`). Object keys follow deterministic prefixes: `videos/{videoId}/original.{ext}` and `thumbnails/{videoId}/thumb.jpg`. `StorageService` instantiates `internalClient` (`S3_ENDPOINT=http://minio:9000`) for API/worker S3 operations and internal FFmpeg reads, and `presignClient` (`S3_PUBLIC_ENDPOINT ?? S3_ENDPOINT`) for client-facing presigned upload URLs. Both clients set `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'`, and `responseChecksumValidation: 'WHEN_REQUIRED'`.
- **Pros:** Official modular AWS SDK v3 (tree-shakeable, strict TypeScript), 100% compatible with both MinIO and AWS S3 (only env vars change for prod), keeps all raw media private, avoids SigV4 hostname mismatches between Docker internal calls and external clients, and prevents AWS SDK v3 flexible-checksum middleware from breaking plain HTTP PUT presigned uploads to MinIO.
- **Cons:** Slightly more configuration surface (internal vs public endpoint env vars).

### Option B: MinIO JavaScript SDK (`minio` package)
- Vendor-specific client optimized for MinIO servers.
- **Pros:** Simple convenience methods tailored to MinIO.
- **Cons:** Ties application code to a MinIO-specific SDK rather than standard AWS SDK v3, offers narrower compatibility with AWS IAM/IRSA/S3 features in production, and weaker alignment with official S3 presigned multipart docs.

### Option C: Separate buckets (`videos` and `thumbnails`) with public-read policy
- Splits media into two buckets and opens `thumbnails` to anonymous public reads.
- **Pros:** Direct unauthenticated CDN/object URLs for thumbnails.
- **Cons:** Adds bucket management and ACL complexity in local setup and prevents centralized authorization enforcement later (Phase 04/05 private/unlisted/draft access rules).

**Recommendation:** **Option A (AWS SDK v3 with single private bucket and dual `S3Client`)** — Production-identical S3 contract, clean prefix organization, safe SigV4 presigning across Docker/client boundaries, and prevents known AWS SDK v3 + MinIO checksum issues.

**Decision:** A (AWS SDK v3 with single private bucket & dual S3Client)

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-03: Large Video Upload Strategy (up to 10GB, Non-Blocking & Resumable)

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"

**Context:** `docs/project-plan.md` requires supporting video files up to **10GB** without blocking or stalling the API and **allowing uploads to resume after connection failures**. Buffering or proxying 10GB files through NestJS exhausts memory, saturates event-loop/network bandwidth, and breaks on timeouts.

**Options:**

### Option A: S3 Presigned Multipart Upload (orchestrated by API, direct client-to-storage)
- Flow: (1) `POST /videos/uploads` validates metadata (`content_type`, `file_size <= 10GB`), creates a `videos` row in `draft` status with a unique `short_code`, initiates `CreateMultipartUploadCommand` on S3/MinIO, and returns `{ video_id, short_code, status: 'draft', upload_id, part_size, total_parts }`. (2) `POST /videos/uploads/:videoId/part-urls` signs requested part numbers (`UploadPartCommand`) in batches (up to 100 per call). (3) Client uploads parts directly to MinIO/S3 via HTTP `PUT` (zero video bytes pass through NestJS). (4) `GET /videos/uploads/:videoId/parts` queries S3 `ListPartsCommand` so an interrupted client resumes from missing parts. (5) `POST /videos/uploads/:videoId/complete` runs `CompleteMultipartUploadCommand` + `HeadObjectCommand`, flips status to `processing`, and enqueues the BullMQ job.
- **Pros:** Zero video bytes traverse the API server; natively resumable per part; parallel part uploads maximize throughput; standard S3 capability supported identically by MinIO and AWS S3; automatic `draft` pre-registration guarantees trackable upload state from byte zero.
- **Cons:** Requires multi-step client orchestration (initiate → sign part URLs → PUT parts → complete) and cleanup for abandoned drafts (`DELETE /videos/uploads/:videoId`).

### Option B: Direct single presigned `PUT` URL
- API returns one `PutObjectCommand` presigned URL for the entire file.
- **Pros:** Simpler 2-step flow.
- **Cons:** AWS S3 caps single `PUT` objects at **5GB** (fails the 10GB requirement!) and cannot resume failed transfers from partial progress.

### Option C: `tus` Resumable Upload Server (proxy through separate service or API)
- Dedicated tus protocol endpoint receiving chunked uploads and forwarding to S3.
- **Pros:** Single standardized HTTP resumable protocol.
- **Cons:** Introduces an extra server/protocol (`tusd`) or routes up to 10GB of traffic through NestJS, increasing infrastructure and bandwidth overhead versus native S3 multipart.

**Recommendation:** **Option A (S3 Presigned Multipart Upload)** — The only option that satisfies 10GB uploads, zero-API-blocking direct transfer, and native resumability (`ListPartsCommand`) with zero extra servers beyond S3/MinIO.

**Decision:** A (S3 Presigned Multipart Upload)

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

---

## TD-04: Video Worker Architecture & Media Extraction

**Scope:** Backend

**Capability:** Transversal — covers: "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Processing involves running `ffprobe` (duration, resolution, codecs, bitrate, fps, format) and `ffmpeg` (extracting a single JPEG frame) on videos up to 10GB. It must run outside the API request lifecycle in a dedicated container (`video-worker` in `compose.yaml`).

**Options:**

### Option A: Dedicated `video-worker` container (standalone NestJS `ApplicationContext`) + native `child_process.execFile` (`ffprobe`/`ffmpeg`) over internal presigned GET URL
- `src/worker.ts` boots `WorkerModule` via `NestFactory.createApplicationContext(WorkerModule)` (no HTTP server, graceful shutdown hooks). `VideoProcessingProcessor` consumes `video-processing` jobs from Redis/BullMQ, requests an internal presigned GET URL from `StorageService` (`http://minio:9000/...`), and invokes `ffprobe`/`ffmpeg` via `child_process.execFile` (no shell interpolation, strict timeout). Only the small JPEG thumbnail is written to a temp path and deleted in `finally`.
- **Pros:** True process & resource isolation in Docker (`video-worker` scales independently from `nestjs-api`); reuses TypeORM entities, configs, and `StorageService` directly with zero schema drift; reading via HTTP Range presigned URL uses **O(1) local disk** even for 10GB videos; avoids deprecated/unmaintained `fluent-ffmpeg` wrapper and prevents command injection via `execFile` argument arrays.
- **Cons:** Requires `ffmpeg` installed in the Docker image (`Dockerfile.worker` and `Dockerfile.dev` for integration tests).

### Option B: In-process BullMQ worker inside `nestjs-api`
- Registers `@Processor` directly in `AppModule`.
- **Pros:** One fewer Docker container.
- **Cons:** Heavy FFmpeg CPU/memory spikes degrade API latency, violates C4 architecture (`Video Worker` is a distinct container), and prevents independent scaling.

### Option C: `fluent-ffmpeg` Node wrapper downloading the full video to `/tmp`
- Downloads the whole video object to local disk before invoking `fluent-ffmpeg`.
- **Pros:** Familiar fluent builder API.
- **Cons:** `fluent-ffmpeg` is officially deprecated/archived; downloading up to 10GB to container disk risks `ENOSPC` crashes and wastes network I/O when only metadata and one frame are needed.

**Recommendation:** **Option A (Dedicated `video-worker` container + native `execFile` over internal presigned URL)** — Preserves container isolation from the C4 diagram, eliminates local disk bottlenecks for 10GB files, prevents shell injection, and drops deprecated dependencies.

**Decision:** A (Dedicated `video-worker` container + native `execFile` over internal presigned URL)

**Libraries:** `@nestjs/bullmq`, `bullmq`

---

## TD-05: Unique Short URL Generation (`short_code`)

**Scope:** Cross-layer

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** `docs/project-plan.md` requires a short, unique URL per video that never conflicts with other videos. The identifier is exposed in public endpoints (`/videos/:shortCode`, `/stream`, `/download`, `/thumbnail`) and must avoid sequential enumeration and ESM/CJS friction in Jest/NestJS.

**Options:**

### Option A: 11-character cryptographically random URL-safe code via Node `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry
- Generates 11 characters from the 64-character URL-safe alphabet `[A-Za-z0-9_-]` using `byte & 63` (zero modulo bias because 64 divides 256 evenly), yielding $64^{11} \approx 2^{66}$ (~7.4 × 10¹⁹) possible IDs. Backed by a PostgreSQL `UNIQUE` constraint on `videos.short_code` and `SAVEPOINT` / `ROLLBACK TO SAVEPOINT` retry (up to 5 attempts) inside the upload initiation transaction.
- **Pros:** Zero external dependencies (no `nanoid` v5 ESM/CJS conflicts with `ts-jest`/CommonJS); YouTube-familiar 11-char length; non-sequential and unguessable; collision-proof via DB constraint + `SAVEPOINT` retry (matching the PostgreSQL transaction safety rule in `.claude/rules/typeorm-queries.md`).
- **Cons:** Tiny manual utility (`~15` lines) instead of a third-party package.

### Option B: `nanoid` package
- Standard ID generator library.
- **Pros:** Minimal code.
- **Cons:** `nanoid` v5 is ESM-only and causes module-resolution issues in Jest/NestJS CommonJS setups without extra transform config.

### Option C: UUID v4 or auto-increment integer in URL
- Uses the primary key directly in public URLs.
- **Pros:** No extra column needed.
- **Cons:** UUIDs are 36 chars (not short); integers expose video count/enumeration and violate the "short unique URL" requirement.

**Recommendation:** **Option A (11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry)** — Short, URL-safe, cryptographically uniform, zero ESM friction, and guaranteed conflict-free by PostgreSQL.

**Decision:** A (11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry)

**Libraries:** —

---

## TD-06: Video Streaming & Download Strategy

**Scope:** Cross-layer

**Capability:** Transversal — covers: "Reprodução via streaming (sem necessidade de download completo)", "Download do vídeo pelo usuário"

**Context:** Anonymous and authenticated users must be able to watch videos progressively (starting playback and seeking without downloading the entire file) and download the full video file. All objects live in a private S3/MinIO bucket.

**Options:**

### Option A: Progressive HTTP Range Streaming (`206 Partial Content`) & Download piped from S3/MinIO through NestJS
- `GET /videos/:shortCode/stream` (`@Public()`, `@SkipThrottle()`) parses the HTTP `Range` header, clamps open-ended ranges (`bytes=start-`) to a bounded chunk size (`5 MiB`) for fast seekable playback, requests `GetObjectCommand({ Range })` from MinIO/S3, and pipes the `Readable` stream directly to the Express `Response` (`206 Partial Content`, `Content-Range`, `Accept-Ranges: bytes`, `416 Range Not Satisfiable` on invalid ranges, `200 OK` when no `Range` header is sent). Stream destruction is bound to `res.on('close')` to avoid leaked sockets. `GET /videos/:shortCode/download` pipes the full object with `Content-Disposition: attachment; filename="<sanitized>"`. `GET /videos/:shortCode/thumbnail` streams the JPEG thumbnail with cache headers.
- **Pros:** O(1) memory on the API (pure stream pipe, zero buffering); works seamlessly with HTML5 `<video>`, `curl`, and E2E supertest tests; keeps object storage bucket private and hides internal storage topology; enables future visibility/access-control checks (Phase 04/05 unlisted/private videos) directly in NestJS without exposing raw S3 URLs.
- **Cons:** Streaming egress flows through the API server (acceptable for Phase 03/MVP; can later evolve to CDN + signed HLS URLs if scale demands).

### Option B: HLS Transcoding (`.m3u8` + `.ts` segments)
- Worker transcodes every uploaded video into multiple adaptive-bitrate HLS resolutions.
- **Pros:** Adaptive bitrate (ABR) streaming for production scale.
- **Cons:** Massive CPU/storage/processing-time increase (transcoding a 10GB video takes hours), dramatically expands Phase 03 scope beyond the stated requirements (metadata + thumbnail + streaming). Can be added in a dedicated future phase.

### Option C: 302 Redirect to S3 Presigned GET URL
- API responds with `302 Found` pointing directly to MinIO/S3.
- **Pros:** Offloads streaming bytes from NestJS.
- **Cons:** Leaks storage endpoint configuration, breaks strict single-origin/BFF proxy assumptions, and complicates direct automated E2E streaming assertions when Docker internal vs host endpoints differ.

**Recommendation:** **Option A (Progressive HTTP Range Streaming `206` piped from S3/MinIO)** — Delivers true non-blocking progressive playback and seeking with constant memory, keeps the bucket private, preserves future authorization flexibility, and avoids unnecessary HLS transcoding complexity in Phase 03.

**Decision:** A (Progressive HTTP Range Streaming `206` piped from S3/MinIO)

**Libraries:** `@aws-sdk/client-s3`

---

## TD-07: Video Status Lifecycle & Processing Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", "Processamento automático do vídeo após upload (extração de duração e metadados)", "Geração automática de thumbnail a partir de um frame do vídeo"

**Context:** Every video progresses asynchronously from upload initiation through background FFmpeg processing. The state machine must reflect reality in PostgreSQL, stay idempotent under BullMQ retries, distinguish transient vs permanent media failures, and handle aborted draft uploads cleanly.

**Options:**

### Option A: 4-state lifecycle (`draft → processing → ready | failed`) with retries, `UnrecoverableError`, and explicit abort cleanup
- States persisted via PostgreSQL enum `video_status_enum`:
  - `draft` — created automatically on `POST /videos/uploads` with `upload_id` populated. Can request part URLs, list uploaded parts, complete, or abort.
  - `processing` — set on `POST /videos/uploads/:videoId/complete` after S3 `CompleteMultipartUpload` + `HeadObject`; `upload_id` cleared; `process-video` job enqueued (`attempts: 3`, exponential backoff `2000ms`).
  - `ready` — set by `video-worker` once metadata and thumbnail are persisted (`duration`, `metadata`, `thumbnail_key`, `processed_at`, `processing_error = null`). Public endpoints serve only `ready` videos (`409 VIDEO_NOT_READY` otherwise).
  - `failed` — set by `video-worker` `@OnWorkerEvent('failed')` ONLY when failure is terminal (`err instanceof UnrecoverableError` for corrupt/invalid media, or `job.attemptsMade >= (job.opts.attempts ?? 1)`). Persists truncated `processing_error`.
- Aborting a `draft` upload (`DELETE /videos/uploads/:videoId`) invokes `AbortMultipartUploadCommand` and deletes the draft row.
- Worker processing is idempotent: if the video is missing or already `ready`, the job exits cleanly without overwriting state.
- **Pros:** Exact minimal state machine matching Phase 03 requirements; transient Redis/MinIO blips retry safely without falsely failing the video; corrupt/non-video uploads fail fast without wasting retries; owner can poll `GET /videos/uploads/:videoId` to observe state transitions and error reasons.
- **Cons:** No automatic cron sweeper for abandoned drafts in Phase 03 (out of scope — can be added as a separate maintenance task later).

### Option B: 2-state lifecycle (`processing | ready`) with hard delete on failure
- Deletes the video row when processing fails.
- **Pros:** Fewer states.
- **Cons:** Loses draft tracking during multipart uploads and destroys diagnostic error feedback for the uploader.

**Recommendation:** **Option A (4-state lifecycle `draft → processing → ready | failed`)** — Explicitly models every real stage of the upload-to-ready flow, surfaces actionable errors, and guarantees retry safety.

**Decision:** A (4-state lifecycle `draft → processing → ready | failed`)

**Libraries:** `bullmq`

---

## TD-08: Video Limits, Allowed Formats, Thumbnail Spec & Rate Limiting

**Scope:** Backend

**Capability:** Transversal — covers: "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance", "Geração automática de thumbnail a partir de um frame do vídeo", "Reprodução via streaming (sem necessidade de download completo)"

**Context:** Phase 03 introduces constraints that must stay consistent across env validation, services, DTOs, worker, and controllers. Additionally, `AuthModule` registers a global `ThrottlerGuard` (10 req / 60s), which would break video seeking (many Range requests) and large multipart upload signing if left unconfigured on video endpoints.

**Options:**

### Option A: Env-driven limits, curated video MIME allowlist, JPEG thumbnail spec, and route-specific throttle overrides
- File size limit: `VIDEO_MAX_FILE_SIZE_BYTES` default `10737418240` (10 GiB).
- Multipart sizing: `VIDEO_MULTIPART_PART_SIZE_BYTES` default `10485760` (10 MiB), S3 floor `5 MiB`, S3 ceiling `10,000` parts (part size auto-scales upward if `fileSize / partSize > 10_000`); max `100` part numbers per `/part-urls` call.
- Allowed MIME types: `video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`, `video/x-msvideo`.
- Thumbnail spec: JPEG frame extracted at `min(duration * 0.1, 5)` seconds (fallback `0s` if duration `<= 1s` or frame extraction fails at seek), scaled via `scale='min(1280,iw)':-2`, `-q:v 2`, validated for JPEG SOI header (`0xFF 0xD8`).
- Rate limiting overrides: `@SkipThrottle()` on `GET /videos/:shortCode/stream` and `GET /videos/:shortCode/thumbnail` (and `/download`); `@Throttle({ default: { limit: 120, ttl: 60000 } })` on `POST /videos/uploads/:videoId/part-urls`; default global limit applies to initiation/complete/abort.
- **Pros:** Enforces the 10GB cap consistently across config, DTOs, and post-complete `HeadObject`; prevents global auth throttle from breaking playback or 10GB uploads; produces crisp, lightweight JPEG thumbnails guaranteed compatible across browsers.
- **Cons:** Fixed allowlist excludes exotic legacy codecs unless added later.

### Option B: Rely on global 10 req/60s throttle and accept any `video/*` MIME type
- Leaves default throttle untouched and allows arbitrary MIME strings.
- **Pros:** Zero override decorators.
- **Cons:** Immediately breaks HTML5 video playback seeking (429 errors within seconds) and prevents uploading a 10GB file (1,000+ parts); accepts invalid MIME formats without predictable file extensions.

**Recommendation:** **Option A (Env-driven limits, curated allowlist, JPEG thumbnail spec, and route-specific throttle overrides)** — Prevents predictable runtime failures (429 on seeks/uploads, invalid S3 part counts, missing extensions) while keeping limits configurable via environment variables.

**Decision:** A (Env-driven limits, curated allowlist, JPEG thumbnail spec, and route-specific throttle overrides)

**Libraries:** `@nestjs/throttler`

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Message Queue Technology | Option A (BullMQ + Redis) | A (BullMQ + Redis) |
| TD-02 | Backend | Object Storage SDK, Bucket Layout & Dual-Endpoint Presigning | Option A (AWS SDK v3 + single private bucket + dual S3Client) | A (AWS SDK v3 + single private bucket + dual S3Client) |
| TD-03 | Cross-layer | Large Video Upload Strategy (up to 10GB, Non-Blocking & Resumable) | Option A (S3 Presigned Multipart Upload) | A (S3 Presigned Multipart Upload) |
| TD-04 | Backend | Video Worker Architecture & Media Extraction | Option A (Dedicated `video-worker` + native `execFile` over presigned URL) | A (Dedicated `video-worker` + native `execFile` over presigned URL) |
| TD-05 | Cross-layer | Unique Short URL Generation (`short_code`) | Option A (11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry) | A (11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry) |
| TD-06 | Cross-layer | Video Streaming & Download Strategy | Option A (Progressive HTTP Range Streaming `206` piped from S3/MinIO) | A (Progressive HTTP Range Streaming `206` piped from S3/MinIO) |
| TD-07 | Backend | Video Status Lifecycle & Processing Failure Handling | Option A (4-state lifecycle `draft → processing → ready \| failed`) | A (4-state lifecycle `draft → processing → ready \| failed`) |
| TD-08 | Backend | Video Limits, Allowed Formats, Thumbnail Spec & Rate Limiting | Option A (Env-driven limits, curated allowlist, JPEG spec, throttle overrides) | A (Env-driven limits, curated allowlist, JPEG spec, throttle overrides) |
