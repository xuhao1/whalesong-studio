export const RENDERER_VERSION: string;
export function normalizePitch(value?: number): number;
export function readWavInfo(bytes: Uint8Array): { sampleRate: number; channels: number; pcmBits: number; frameCount: number };
export function runtimePrograms(config?: { python?: string; ffmpeg?: string }): { python: string; ffmpeg: string };
export function renderPitchWav(bytes: Uint8Array, semitones?: number, options?: { signal?: AbortSignal; python?: string; ffmpeg?: string }): Promise<Buffer>;
