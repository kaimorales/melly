import { formatLectureTime, timeLocator } from './course-lecture-api';

export interface StudySource {
  kind: 'wiki' | 'file';
  id: string;
  locator: string;
  quote: string;
  title: string;
}

export interface NoteSummary {
  id: string;
  body: string;
  question: string;
  title: string;
  updatedAt: number;
  dueAt: number | null;
  version: number;
}

export interface StudyNote extends NoteSummary {
  source: StudySource | null;
  links: StudySource[];
}

export interface NoteInput {
  id: string;
  expectedVersion: number | null;
  source: StudySource | null;
  body: string;
  question: string;
}

export interface NoteCursor { updatedAt: number; id: string }
export interface NotePage { items: NoteSummary[]; next: NoteCursor | null }
export type Rating = 'again' | 'hard' | 'good' | 'easy';
export interface RecallContext { id: string; question: string; firstAnswer: string | null; usedHint: boolean }
export interface AttemptDraft { answer: string; usedHint: boolean; context?: RecallContext | null }
export interface ReviewInput extends AttemptDraft { id: string; expectedVersion: number; rating: Rating }
export interface Review extends AttemptDraft {
  id: string; question: string; rating: Rating; reviewedAt: number; nextDueAt: number;
}
export interface DueQuestion { id: string; question: string; version: number; dueAt: number }

export function describeLocation(source: StudySource): string {
  if (source.kind === 'wiki') return source.locator.replace(/^#/, '').replaceAll('_', ' ') || 'Article';
  const page = /^page:(\d+)$/.exec(source.locator);
  if (page) return 'Page ' + page[1];
  const lines = /^lines:(\d+)-(\d+)$/.exec(source.locator);
  if (lines) return lines[1] === lines[2] ? 'Line ' + lines[1] : 'Lines ' + lines[1] + '–' + lines[2];
  const time = timeLocator(source.locator);
  if (time) return formatLectureTime(time.startMs);
  return source.locator;
}

export function scheduleLabel(due: number): string {
  const minutes = Math.ceil((due - Date.now()) / 60000);
  if (minutes <= 0) return 'Ready now';
  if (minutes < 60) return 'In ' + minutes + (minutes === 1 ? ' minute' : ' minutes');
  return new Intl.DateTimeFormat(undefined, { month:'short', day:'numeric', year: new Date(due).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }).format(due);
}

export type AnnotationRegion = { kind:'article' } | {kind:'page';page:number} | {kind:'lines';first:number;last:number};
export interface NoteMark { noteId:string;label:string;locator:string;quote:string }
export interface NoteMarks { items:NoteMark[];next:number|null }

