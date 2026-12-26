# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `docker compose ps minio` — expect `healthy` (`minio-init` exits 0 after creating `streamtube-videos`)
- **Video Worker:** `docker compose logs --tail 20 video-worker` — expect `Video worker listening on queue "video-processing"`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000` (includes `ffmpeg`/`ffprobe` for integration tests)
- `video-worker` — Standalone NestJS BullMQ worker (`src/worker.ts` + `WorkerModule`) with `ffmpeg`/`ffprobe`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP capture, ports `1025` (SMTP) and `8025` (Web UI)
- `minio` — S3-compatible object storage (`pgsty/minio:latest` mirror), ports `9000` (API) and `9001` (console)
- `minio-init` — One-shot `pgsty/mc:latest` init container creating bucket `streamtube-videos`
- `redis` — Redis 7 (`--appendonly yes`), port `6379` (BullMQ backend)

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker                     # Run compiled video worker
npm run start:worker:dev                 # Run video worker via ts-node

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `GEMINI.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the run_command tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.agents/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles: ["dotenv/config"]` — without this, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`, `StorageModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- `src/worker.ts` boots `WorkerModule` as a standalone NestJS application context (`NestFactory.createApplicationContext`) with no HTTP server

## Videos Module & Processing Pipeline (Phase 03)

- **Modules:** `src/storage/` (`StorageModule`, `StorageService` — dual `S3Client` for internal `S3_ENDPOINT` and presigned `S3_PUBLIC_ENDPOINT`, `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'`), `src/videos/` (`VideosModule`, `VideosController`, `VideoUploadsService`, `VideosService`, `MediaProcessorService`, `Video` entity, `short-code.util.ts`, `range-parser.util.ts`, `exceptions/`), and `src/worker/` (`WorkerModule`, `VideoProcessingProcessor`).
- **Database:** `videos` table (migration `CreateVideos`), FK `channel_id → channels.id` (`ON DELETE CASCADE`), unique 11-char `short_code`, `video_status_enum` (`draft`, `processing`, `ready`, `failed`), `file_size` (`bigint` up to 10 GiB), `duration`, `metadata` (`jsonb`), `storage_key`, `thumbnail_key`, `upload_id`, `processing_error`, `processed_at`.
- **Queue:** BullMQ on Redis (`video-processing` queue, `process-video` job, 3 attempts, exponential backoff `2000ms`, `UnrecoverableError` on invalid/corrupt media, prefix via `BULLMQ_PREFIX`).
- **Authenticated upload endpoints:**
  - `POST /videos/uploads` — validates MIME & 10 GiB cap, creates `draft` video, starts S3 multipart upload
  - `POST /videos/uploads/:videoId/part-urls` — signs batch presigned `PUT` part URLs (throttle `120/60s`)
  - `GET /videos/uploads/:videoId/parts` — lists uploaded parts from S3/MinIO for resumability
  - `POST /videos/uploads/:videoId/complete` — completes multipart upload, verifies via `HeadObject`, sets `processing`, enqueues job
  - `DELETE /videos/uploads/:videoId` — aborts multipart upload and deletes draft row
  - `GET /videos/uploads/:videoId` — returns owner status/metadata/errors across all states
- **Public playback & download endpoints (`@Public()`, `@SkipThrottle()` on binary streams):**
  - `GET /videos/:shortCode` — metadata and media URLs (only when `ready`, `409 VIDEO_NOT_READY` otherwise)
  - `GET /videos/:shortCode/stream` — progressive HTTP Range streaming (`206 Partial Content`, `416`, `200`)
  - `GET /videos/:shortCode/download` — full video stream with `Content-Disposition: attachment`
  - `GET /videos/:shortCode/thumbnail` — generated JPEG thumbnail stream (`image/jpeg`)
- **Env vars:** `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `S3_PRESIGNED_URL_EXPIRES_IN`, `VIDEO_MAX_FILE_SIZE_BYTES`, `VIDEO_MULTIPART_PART_SIZE_BYTES`, `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `BULLMQ_PREFIX`, `WORKER_CONCURRENCY`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
