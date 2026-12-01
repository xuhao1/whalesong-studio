import type { NativeCloudSettings } from '../../shared/types.js'
import type { NovelCore, ProjectRuntime } from '../core.js'
export interface NativeSpeechRuntime {
  cloudProject: string
  config: NativeCloudSettings
  credentialsAvailable: boolean
  credentialsChecked: boolean
  journal: any
  transport: any
  operations: any
  checkCredentials(): Promise<boolean>
  close(): void
}
export function adcHeaderSource(loadAuth?: () => Promise<any>): () => Promise<{authorization: string}>
export function validateNativeCloud(config: NativeCloudSettings): NativeCloudSettings
export function createNativeSpeech(options: {config: NativeCloudSettings;stateDirectory: string; getAuthorizationHeaders?: (...args: any[]) => Promise<any>;request?: any}): Promise<NativeSpeechRuntime | undefined>
export function speechStatus(core: NovelCore, runtime?: ProjectRuntime, options?: {checkCredentials?: boolean}): Promise<any>
