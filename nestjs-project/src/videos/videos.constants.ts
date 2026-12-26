export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const PROCESS_VIDEO_JOB = 'process-video';

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/x-msvideo',
] as const;

export type AllowedVideoMimeType = (typeof ALLOWED_VIDEO_MIME_TYPES)[number];

export const MIME_TO_EXTENSION: Record<AllowedVideoMimeType, string> = {
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-msvideo': 'avi',
};

export const S3_MIN_PART_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const S3_MAX_PARTS = 10_000;
export const MAX_PART_URLS_PER_REQUEST = 100;
export const STREAM_DEFAULT_CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const DEFAULT_JOB_ATTEMPTS = 3;
export const DEFAULT_JOB_BACKOFF_DELAY_MS = 2000;

export interface ProcessVideoJobPayload {
  videoId: string;
  storageKey: string;
  mimeType: string;
}
