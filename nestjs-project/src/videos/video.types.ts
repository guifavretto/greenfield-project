export interface VideoMetadata {
  width: number;
  height: number;
  codec: string;
  audio_codec: string | null;
  bitrate: number | null;
  fps: number | null;
  format: string;
}
