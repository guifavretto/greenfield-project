import { Logger } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  InvalidMediaError,
  MediaProcessorService,
} from './media-processor.service';

const execFileAsync = promisify(execFile);

describe('MediaProcessorService (integration)', () => {
  const service = new MediaProcessorService();
  const sampleVideoPath = join(tmpdir(), `streamtube-test-${Date.now()}.mp4`);
  const bogusFilePath = join(tmpdir(), `streamtube-bogus-${Date.now()}.mp4`);
  let logSpies: jest.SpyInstance[] = [];

  beforeAll(async () => {
    logSpies = [
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined),
    ];
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=24',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoPath,
    ]);
    await writeFile(bogusFilePath, Buffer.from('not a real video file'));
  });

  afterAll(async () => {
    for (const spy of logSpies) {
      spy.mockRestore();
    }
    await rm(sampleVideoPath, { force: true });
    await rm(bogusFilePath, { force: true });
  });

  it('extracts duration and metadata from a real MP4', async () => {
    const { duration, metadata } =
      await service.extractMetadata(sampleVideoPath);

    expect(duration).toBeGreaterThan(1.5);
    expect(duration).toBeLessThan(2.5);
    expect(metadata.width).toBe(320);
    expect(metadata.height).toBe(240);
    expect(metadata.codec).toBe('h264');
    expect(metadata.audio_codec).toBe('aac');
    expect(metadata.fps).toBe(24);
  });

  it('generates a valid JPEG thumbnail buffer', async () => {
    const thumb = await service.generateThumbnail(
      sampleVideoPath,
      2,
      'test-vid',
    );

    expect(thumb.length).toBeGreaterThan(500);
    expect(thumb[0]).toBe(0xff);
    expect(thumb[1]).toBe(0xd8);
  });

  it('throws InvalidMediaError for corrupt input', async () => {
    await expect(service.extractMetadata(bogusFilePath)).rejects.toThrow(
      InvalidMediaError,
    );
  });
});
