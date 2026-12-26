import { Injectable, Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { VideoMetadata } from './video.types';

const execFileAsync = promisify(execFile);

const EXEC_TIMEOUT_MS = 60_000;
const EXEC_MAX_BUFFER_BYTES = 10 * 1024 * 1024;

export class InvalidMediaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMediaError';
  }
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  bit_rate?: string;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    bit_rate?: string;
    format_name?: string;
  };
}

export function parseFrameRate(raw?: string): number | null {
  if (!raw || raw === '0/0') {
    return null;
  }
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return null;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * 100) / 100
    : null;
}

export function parseFfprobeOutput(rawJson: string): {
  duration: number;
  metadata: VideoMetadata;
} {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(rawJson) as FfprobeOutput;
  } catch {
    throw new InvalidMediaError('ffprobe returned invalid JSON output');
  }

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw new InvalidMediaError('No video stream found in uploaded file');
  }

  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const rawDuration = parsed.format?.duration ?? videoStream.duration;
  const duration = Number(rawDuration);

  if (!Number.isFinite(duration) || duration <= 0) {
    throw new InvalidMediaError('Video duration is missing or invalid');
  }

  const rawBitrate = parsed.format?.bit_rate ?? videoStream.bit_rate;
  const parsedBitrate = rawBitrate ? Number(rawBitrate) : null;

  return {
    duration: Math.round(duration * 1000) / 1000,
    metadata: {
      width: videoStream.width ?? 0,
      height: videoStream.height ?? 0,
      codec: videoStream.codec_name ?? 'unknown',
      audio_codec: audioStream?.codec_name ?? null,
      bitrate:
        parsedBitrate !== null && Number.isFinite(parsedBitrate)
          ? parsedBitrate
          : null,
      fps:
        parseFrameRate(videoStream.avg_frame_rate) ??
        parseFrameRate(videoStream.r_frame_rate),
      format: parsed.format?.format_name ?? 'unknown',
    },
  };
}

export function computeThumbnailTimestamp(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 1) {
    return 0;
  }
  return Math.min(durationSeconds * 0.1, 5);
}

@Injectable()
export class MediaProcessorService {
  private readonly logger = new Logger(MediaProcessorService.name);

  async extractMetadata(
    inputUrl: string,
  ): Promise<{ duration: number; metadata: VideoMetadata }> {
    let stdout: string;
    try {
      const result = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'quiet',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          inputUrl,
        ],
        {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: EXEC_MAX_BUFFER_BYTES,
        },
      );
      stdout = result.stdout;
    } catch (error) {
      const err = error as { stderr?: string; message?: string };
      const message = err.stderr?.trim() || err.message || 'ffprobe failed';
      this.logger.warn(`ffprobe rejected input: ${message}`);
      throw new InvalidMediaError(`Unable to probe media file: ${message}`);
    }

    return parseFfprobeOutput(stdout);
  }

  async generateThumbnail(
    inputUrl: string,
    durationSeconds: number,
    videoId: string,
  ): Promise<Buffer> {
    const tmpPath = join(
      tmpdir(),
      `streamtube-thumb-${videoId}-${randomUUID()}.jpg`,
    );
    const seekSeconds = computeThumbnailTimestamp(durationSeconds);

    try {
      let buffer = await this.captureFrame(inputUrl, seekSeconds, tmpPath);

      if ((!buffer || buffer.length < 2) && seekSeconds > 0) {
        buffer = await this.captureFrame(inputUrl, 0, tmpPath);
      }

      if (
        !buffer ||
        buffer.length < 2 ||
        buffer[0] !== 0xff ||
        buffer[1] !== 0xd8
      ) {
        throw new InvalidMediaError('Generated thumbnail is not a valid JPEG');
      }

      return buffer;
    } finally {
      await rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }

  private async captureFrame(
    inputUrl: string,
    seekSeconds: number,
    outputPath: string,
  ): Promise<Buffer | null> {
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-ss',
          seekSeconds.toFixed(2),
          '-i',
          inputUrl,
          '-frames:v',
          '1',
          '-vf',
          "scale='min(1280,iw)':-2",
          '-q:v',
          '2',
          outputPath,
        ],
        {
          timeout: EXEC_TIMEOUT_MS,
          maxBuffer: EXEC_MAX_BUFFER_BYTES,
        },
      );
      return await readFile(outputPath);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `ffmpeg frame capture failed at ${seekSeconds}s: ${msg}`,
      );
      return null;
    }
  }
}
