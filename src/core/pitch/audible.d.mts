export function sha256(bytes: string | Uint8Array): string;
export function identityHash(value: any): string;
export function readAuthorizedAudio(project: any, asset: string, options?: { baseline?: boolean; maxBytes?: number }): Promise<Buffer>;
export function writeAuthorizedAudio(project: any, asset: string, bytes: Uint8Array): Promise<string>;
export function resolvePitchAsset(project: any, request: { asset: string; semitones?: number; identity: any; recheck: (identity: any) => Promise<boolean> }, signal?: AbortSignal): Promise<any>;
