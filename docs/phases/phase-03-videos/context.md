---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-26T10:12:36-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T11:37:20-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-26T10:12:36-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-26T10:12:36-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-26T10:12:36-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-26T10:12:36-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-26T10:12:36-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** Edição de metadados do vídeo, categorias, visibilidade pública/unlisted, painel de administração do canal, página pública do canal, página de visualização/player frontend (`next-frontend/`), likes/comentários/inscrições e transcodificação adaptativa HLS/DASH.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — interface de upload e player de vídeo ficam fora do escopo desta fase (Fase 05 e escopo explícito de backend).

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (authentication, global JWT guard, global validation/error filters, `ChannelsModule` with 1:1 user→channel ownership).

**Neighbors (for boundary detection only):** Fase 02 — Cadastro, Login e Gerenciamento de Conta (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ + Redis) | @nestjs/bullmq, bullmq |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Object Storage SDK, Bucket Layout & Dual-Endpoint Presigning | decided | A (AWS SDK v3 + single private bucket & dual S3Client) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Cross-layer | Large Video Upload Strategy (up to 10GB, Non-Blocking & Resumable) | decided | A (S3 Presigned Multipart Upload) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Video Worker Architecture & Media Extraction | decided | A (Dedicated `video-worker` container + native `execFile` over internal presigned URL) | @nestjs/bullmq, bullmq |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Cross-layer | Unique Short URL Generation (`short_code`) | decided | A (11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry) | — |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Cross-layer | Video Streaming & Download Strategy | decided | A (Progressive HTTP Range Streaming `206` piped from S3/MinIO) | @aws-sdk/client-s3 |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle & Processing Failure Handling | decided | A (4-state lifecycle `draft → processing → ready \| failed`) | bullmq |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Video Limits, Allowed Formats, Thumbnail Spec & Rate Limiting | decided | A (Env-driven limits, curated allowlist, JPEG spec, throttle overrides) | @nestjs/throttler |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`
- `docs/decisions/technical-decisions-phase-01-configuracao-base.md`
- `docs/decisions/technical-decisions-phase-02-auth.md`
- `docs/decisions/technical-decisions-openapi-docs-nestjs.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-02 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04, phase-03-videos/TD-07 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-03, phase-03-videos/TD-08 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-03, phase-03-videos/TD-07 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-04, phase-03-videos/TD-07 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04, phase-03-videos/TD-08 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-05 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-06, phase-03-videos/TD-08 |
| Download do vídeo pelo usuário | phase-03-videos/TD-06 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** BullMQ + Redis — Matches the C4 container diagram, offers official NestJS 11 support via `@nestjs/bullmq`, keeps Docker resource usage minimal, handles retries and unrecoverable failures out of the box, and aligns with the BullMQ testing pattern already sketched in `testing-guide-nestjs-project/references/external-systems.md`.

**Libraries:** `@nestjs/bullmq`, `bullmq`

### phase-03-videos/TD-02

**Recommendation:** AWS SDK v3 with single private bucket and dual `S3Client` — Production-identical S3 contract, clean prefix organization (`videos/{videoId}/original.{ext}` and `thumbnails/{videoId}/thumb.jpg`), safe SigV4 presigning across Docker/client boundaries, and prevents known AWS SDK v3 + MinIO flexible-checksum issues via `requestChecksumCalculation: 'WHEN_REQUIRED'`.

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

### phase-03-videos/TD-03

**Recommendation:** S3 Presigned Multipart Upload — The only option that satisfies 10GB uploads, zero-API-blocking direct transfer, and native resumability (`ListPartsCommand`) with zero extra servers beyond S3/MinIO. Auto-creates the `Video` row in `draft` status on initiation.

**Libraries:** `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`

### phase-03-videos/TD-04

**Recommendation:** Dedicated `video-worker` container + native `execFile` over internal presigned URL — Preserves container isolation from the C4 diagram (`src/worker.ts` + `WorkerModule` via `NestFactory.createApplicationContext`), eliminates local disk bottlenecks for 10GB files, prevents shell injection, and drops deprecated `fluent-ffmpeg`.

**Libraries:** `@nestjs/bullmq`, `bullmq`

### phase-03-videos/TD-05

**Recommendation:** 11-char `crypto.randomBytes` + DB `UNIQUE` + `SAVEPOINT` retry — Short, URL-safe (`[A-Za-z0-9_-]{11}`), cryptographically uniform (~66 bits entropy), zero ESM/CJS friction, and guaranteed conflict-free by PostgreSQL.

**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Progressive HTTP Range Streaming `206` piped from S3/MinIO — Delivers true non-blocking progressive playback and seeking (`Accept-Ranges: bytes`, `416 Range Not Satisfiable`, bounded open-ended range chunk of 5 MiB) with O(1) memory, keeps the bucket private, preserves future authorization flexibility, and handles download (`Content-Disposition: attachment`) and thumbnail (`image/jpeg`) streaming.

**Libraries:** `@aws-sdk/client-s3`

### phase-03-videos/TD-07

**Recommendation:** 4-state lifecycle `draft → processing → ready | failed` — Explicitly models every real stage of the upload-to-ready flow, retries transient errors (3 attempts, exponential backoff `2000ms`), fails fast via `UnrecoverableError` on corrupt/invalid media while persisting `processing_error`, and cleans up aborted drafts via `AbortMultipartUploadCommand` + row deletion.

**Libraries:** `bullmq`

### phase-03-videos/TD-08

**Recommendation:** Env-driven limits, curated allowlist, JPEG thumbnail spec, and route-specific throttle overrides — Enforces 10 GiB max file size, 5 MiB min / 10 MiB default part size (max 10,000 parts), curated MIME allowlist (`video/mp4`, `video/webm`, `video/quicktime`, `video/x-matroska`, `video/x-msvideo`), JPEG thumbnail (`scale='min(1280,iw)':-2`, `-q:v 2`), `@SkipThrottle()` on stream/download/thumbnail, and `@Throttle({ default: { limit: 120, ttl: 60000 } })` on `part-urls`.

**Libraries:** `@nestjs/throttler`

## Inherited Decisions Detail

### phase-01-configuracao-base (Config & TypeORM)

**Recommendation:** `@nestjs/config` with `registerAs()` namespaced config files in `src/config/` validated via Joi (`src/config/env.validation.ts`). TypeORM with `synchronize: false` at runtime, CLI-generated migrations in `src/database/migrations/`, and `autoLoadEntities: true` (with explicit `TypeOrmModule.forFeature([Entity])` per domain module).

### phase-02-auth/TD-02 & TD-06 & TD-07 & TD-08

**Recommendation:** Custom global `JwtAuthGuard` (`@Public()` opt-out, `@CurrentUser()` extracting `{ sub, email }`), global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`), global `DomainExceptionFilter` + `ValidationExceptionFilter` returning `{ statusCode, error, message }`, and global `ThrottlerGuard` (`ttl: 60000, limit: 10`).

### openapi-docs-nestjs

**Recommendation:** `@nestjs/swagger` with CLI plugin (`introspectComments: true`, `classValidatorShim: true`, `dtoFileNameSuffix: [".dto.ts", ".entity.ts"]`), explicit `@ApiTags`/`@ApiOperation`/`@ApiResponse` referencing `ApiErrorEnvelope`, `@ApiBearerAuth('access-token')` on protected routes, and static `openapi.json` export via `npm run openapi:export`.

## Inherited Conventions

- _(from phase 01)_ All Node/npm/npx/tsc/test/migration commands execute strictly inside the `nestjs-api` container (`docker compose exec nestjs-api ...`).
- _(from phase 01)_ Docker Compose service names (`db`, `mailpit`, `minio`, `redis`) are always used as hosts — never `localhost` inside containers.
- _(from phase 01)_ Namespaced config files (`registerAs`) injected via `ConfigType<typeof cfg>` (`import type`).
- _(from phase 02)_ Every entity uses explicit `@Entity('table_name')`, UUID PK, `snake_case` columns matching properties, `@CreateDateColumn()` / `@UpdateDateColumn()`, and both sides of relations defined.
- _(from phase 02)_ Services never throw NestJS HTTP exceptions — always throw `DomainException` subclasses mapped by `DomainExceptionFilter`.
- _(from phase 02)_ `TypeOrmModule.forFeature([Entity])` must live in the owning domain module; migrations are generated via TypeORM CLI and never edited after execution.
- _(from phase 02)_ PostgreSQL transactions catching unique constraint violations must wrap the risky statement in `SAVEPOINT` / `ROLLBACK TO SAVEPOINT`.
- _(from phase 02)_ Request DTOs use `class-validator` + JSDoc comments (zero redundant `@ApiProperty`); response DTOs use explicit `@ApiProperty`.
- _(from phase 02)_ Integration and E2E suites share the `streamtube` Postgres DB and must execute with `--runInBand`; `cleanAllTables()` deletes child tables before parent tables.

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|------------|--------|--------------|-----------|
| Frontend video upload & player screens | deferred | phase-03-videos | Backend-only challenge scope; UI planned for Fase 05 |
| Abandoned draft upload garbage-collection job | deferred | phase-03-videos | Out of Phase 03 MVP scope; manual abort endpoint delivered |
| Adaptive bitrate HLS/DASH transcoding | deferred | phase-03-videos | Progressive Range streaming `206` covers Phase 03 without multi-hour transcoding overhead |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Video upload & player UI (`next-frontend/`) | deferred | Challenge explicitly scopes Phase 03 to backend API, worker, infra, and planning artifacts | — |

## Testing Requirements

Extracted from `.claude/skills/testing-guide-nestjs-project/SKILL.md`:

- **Unit (`*.spec.ts`, colocated):** Pure logic with collaborators mocked (utilities, `StorageService` command mapping, `VideoUploadsService` branching/limits/compensation, `MediaProcessorService` parsing, `VideoProcessingProcessor` retry/unrecoverable handling, `VideosService` range/status logic, and module DI compilation tests `*.module.spec.ts`). No DB or external network I/O allowed.
- **Integration (`*.integration-spec.ts`, colocated):** Real Docker services — PostgreSQL (`createTestDataSource` with explicit entity classes, `cleanAllTables` in `beforeEach`), MinIO (real S3 multipart + PUT via presigned URL + Range GET + cleanup), Redis/BullMQ (isolated queue `prefix` for producer tests so live worker does not race), and real `ffmpeg`/`ffprobe` (synthetic MP4 generated via `ffmpeg -f lavfi`). Also update `migrations.integration-spec.ts` to cover `CreateVideos`.
- **End-to-End (`test/videos.e2e-spec.ts`):** Full HTTP cycle via `supertest` reproducing `main.ts` global pipes/filters, clearing DB and `ThrottlerStorage` in `beforeEach`. Must exercise full upload → direct MinIO PUT → resume `ListParts` → complete → live `video-worker` processing → `ready` → anonymous `GET /videos/:shortCode`, Range streaming `206`/`416`/`200`, download attachment, JPEG thumbnail magic bytes, and corrupt file → `failed`.
- **Anti-patterns avoided:** No controller unit tests; no mocking configured libs when real test config works; no `repository.delete({})`; always close app/clients in `afterAll`; always run integration/E2E with `--runInBand`.
