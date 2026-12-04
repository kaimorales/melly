// Rust resolves these opaque positions against the current project or installed archive.
export interface LearningLocation {
  kind: 'wiki' | 'file';
  id: string;
  locator: string;
}
export interface LearningSource extends LearningLocation {
  title: string;
  quote: string;
}
export type LearningTarget = Pick<LearningLocation, 'kind' | 'id'> &
  Partial<Pick<LearningSource, 'title' | 'quote' | 'locator'>>;

export interface LearningScope {
  inReader?:boolean;
  passage?: LearningSource | null;
  wiki?: boolean;
  files?: boolean;
  notes?: boolean;
  progress?: boolean;
}

export const hasLearningSources = (scope?: LearningScope) =>
  Boolean(scope?.passage || scope?.wiki || scope?.files || scope?.notes || scope?.progress);
