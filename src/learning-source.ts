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
