---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-26T11:39:00-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-26T11:37:20-03:00"
issues:
  - id: ICC-1
    status: resolved
    summary: "Global ThrottlerGuard (10 req/60s from AuthModule) would break HTTP Range seeking and multipart part URL signing on video endpoints."
    resolved_by: "phase-03-videos/TD-08"
  - id: DG-1
    status: resolved
    summary: "VideoUploadsService needs the authenticated user's channel, but ChannelsService currently only exposes createChannel()."
    resolved_by: "SI-03.5 (add ChannelsService.findByUserId to preserve module encapsulation)"
  - id: AMB-1
    status: resolved
    summary: "Producer integration tests and the live video-worker container share Redis; running both on the same BullMQ prefix causes worker consumption races."
    resolved_by: "BullMQ prefix configuration via queue.config.ts (BULLMQ_PREFIX) allowing isolated test prefix in integration specs while E2E exercises the live worker on the default prefix."
  - id: IC-1
    status: resolved
    summary: "AWS SDK v3 flexible checksum middleware adds CRC32 headers by default, which can break plain HTTP PUT presigned UploadPart requests against MinIO."
    resolved_by: "phase-03-videos/TD-02 (configure requestChecksumCalculation: 'WHEN_REQUIRED' and responseChecksumValidation: 'WHEN_REQUIRED' on S3Client)."
  - id: DG-2
    status: resolved
    summary: "Existing cleanAllTables() and migrations.integration-spec.ts only track Phase 02 tables and would fail on FK constraints or leave video_status_enum behind after adding videos."
    resolved_by: "SI-03.3 (update ALL_ENTITIES, cleanAllTables deletion order, MANAGED_TABLES, and DROP TYPE IF EXISTS video_status_enum)."
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

- **ICC-1 (resolved by `phase-03-videos/TD-08`):** Global `ThrottlerGuard` (10 req/60s) inherited from `AuthModule` would return `429` during video seeking and large multipart uploads. Resolved with `@SkipThrottle()` on streaming/download/thumbnail routes and `@Throttle({ default: { limit: 120, ttl: 60000 } })` on `POST /videos/uploads/:videoId/part-urls`.
- **DG-1 (resolved by `SI-03.5`):** `ChannelsService` lacked a lookup method for `VideosModule` to resolve the authenticated user's channel without bypassing module boundaries. Resolved by adding `ChannelsService.findByUserId(userId)`.
- **AMB-1 (resolved by `queue.config.ts` / `SI-03.1`):** Producer integration tests needed isolation from the live `video-worker` container in Redis. Resolved by exposing `BULLMQ_PREFIX` in `queue.config.ts` so producer tests assert queued jobs on an isolated prefix while E2E tests exercise the real `video-worker`.
- **IC-1 (resolved by `phase-03-videos/TD-02`):** Verified via Context7 (`/aws/aws-sdk-js-v3`) that flexible checksums alter streaming headers (`aws-chunked`). Resolved by setting `requestChecksumCalculation: 'WHEN_REQUIRED'` and `responseChecksumValidation: 'WHEN_REQUIRED'` on both `S3Client` instances.
- **DG-2 (resolved by `SI-03.3`):** Adding the `videos` table referencing `channels(id)` requires updating `cleanAllTables()` in `src/test/create-test-data-source.ts` (deleting `"videos"` before `"channels"`) and `src/database/migrations.integration-spec.ts` (adding `CreateVideos`, `'videos'`, and dropping `video_status_enum`).
