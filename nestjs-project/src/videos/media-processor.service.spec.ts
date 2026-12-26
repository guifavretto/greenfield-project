import {
  computeThumbnailTimestamp,
  InvalidMediaError,
  parseFfprobeOutput,
  parseFrameRate,
} from './media-processor.service';

describe('MediaProcessorService helpers (unit)', () => {
  describe('parseFrameRate', () => {
    it('parses fraction and decimal frame rates', () => {
      expect(parseFrameRate('30000/1001')).toBe(29.97);
      expect(parseFrameRate('24/1')).toBe(24);
      expect(parseFrameRate('60')).toBe(60);
    });

    it('returns null for zero or invalid frame rates', () => {
      expect(parseFrameRate('0/0')).toBeNull();
      expect(parseFrameRate(undefined)).toBeNull();
      expect(parseFrameRate('bad/rate')).toBeNull();
    });
  });

  describe('parseFfprobeOutput', () => {
    it('extracts duration and video/audio metadata', () => {
      const json = JSON.stringify({
        streams: [
          {
            codec_type: 'video',
            codec_name: 'h264',
            width: 1280,
            height: 720,
            avg_frame_rate: '30/1',
          },
          {
            codec_type: 'audio',
            codec_name: 'aac',
          },
        ],
        format: {
          duration: '12.3456',
          bit_rate: '1500000',
          format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
        },
      });

      expect(parseFfprobeOutput(json)).toEqual({
        duration: 12.346,
        metadata: {
          width: 1280,
          height: 720,
          codec: 'h264',
          audio_codec: 'aac',
          bitrate: 1500000,
          fps: 30,
          format: 'mov,mp4,m4a,3gp,3g2,mj2',
        },
      });
    });

    it('throws InvalidMediaError on malformed JSON', () => {
      expect(() => parseFfprobeOutput('{broken')).toThrow(InvalidMediaError);
    });

    it('throws InvalidMediaError when no video stream exists', () => {
      const json = JSON.stringify({
        streams: [{ codec_type: 'audio', codec_name: 'mp3' }],
        format: { duration: '10' },
      });

      expect(() => parseFfprobeOutput(json)).toThrow(InvalidMediaError);
    });

    it('throws InvalidMediaError when duration is missing or non-positive', () => {
      const json = JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'h264' }],
        format: { duration: '0' },
      });

      expect(() => parseFfprobeOutput(json)).toThrow(InvalidMediaError);
    });
  });

  describe('computeThumbnailTimestamp', () => {
    it('returns 0 for short videos (<= 1s)', () => {
      expect(computeThumbnailTimestamp(0.5)).toBe(0);
      expect(computeThumbnailTimestamp(1)).toBe(0);
    });

    it('returns 10% capped at 5 seconds for longer videos', () => {
      expect(computeThumbnailTimestamp(20)).toBe(2);
      expect(computeThumbnailTimestamp(300)).toBe(5);
    });
  });
});
