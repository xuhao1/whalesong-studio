export function audibleScript(core: any, runtime: any, canonicalScript: any, signal?: AbortSignal, options?: { viewOnly?: boolean }): Promise<any>;
export function audiblePerformance(core: any, runtime: any, line: any, options?: { signal?: AbortSignal; legacyRecipeKey?: string; recheck?: () => Promise<boolean> }): Promise<any>;
export function retryLocalPitch(core: any, runtime: any, params: { chapter: string; lines?: string[] }, signal?: AbortSignal): Promise<any>;
export function pitchPreview(core: any, runtime: any, params: any, signal?: AbortSignal): Promise<any>;
export function pitchProfileHash(core: any, runtime: any, owner: any): Promise<string>;
export function saveAuditionProof(core: any, runtime: any, params: any): Promise<boolean | undefined>;
export function withoutPitch(value: any): any;
export function auditionSampleHash(project: any, asset?: string): Promise<string | undefined>;
