import type { FrameRate, TimeUs } from "../types/editor";

export const US_PER_SEC = 1_000_000;

export function formatTimecode(timeUs: TimeUs, fps: FrameRate = { num: 30, den: 1 }): string {
  const clamped = Math.max(0, Math.floor(timeUs));
  const nominalFps = Math.max(1, Math.round(fps.num / Math.max(1, fps.den)));
  const totalFrames = Math.floor((clamped * fps.num) / (US_PER_SEC * Math.max(1, fps.den)));
  const frames = totalFrames % nominalFps;
  const totalSecs = Math.floor(totalFrames / nominalFps);
  const secs = totalSecs % 60;
  const totalMins = Math.floor(totalSecs / 60);
  const mins = totalMins % 60;
  const hours = Math.floor(totalMins / 60);

  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(hours)}:${pad(mins)}:${pad(secs)}:${pad(frames)}`;
}

export function formatDurationShort(timeUs: TimeUs): string {
  const secs = Math.max(0, timeUs / US_PER_SEC);
  const m = Math.floor(secs / 60);
  const s = Math.floor(secs % 60);
  return `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
