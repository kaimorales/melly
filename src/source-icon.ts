import type { Source } from './types';

export function sourceIcon(source: Source): string {
  if (source.kind === 'concept') return 'map';
  if (source.kind === 'chat') return 'message';
  if (source.kind === 'study') return 'edit';
  if (source.kind === 'file' || source.reading?.kind === 'file') return 'file';
  if (source.kind === 'reading') return 'book';
  return 'globe';
}
