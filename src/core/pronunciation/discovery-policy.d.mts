import type { Project } from '../project.js'
export function commonTermText(text: string): boolean
export function uncommonPronunciationParts(text: string): {spelling: string; start: number; end: number; surface: string}[]
export function isUncommonPronunciationTerm(text: string): boolean
export function pronunciationDiscoveryLanguage(project: Project): Promise<string>
