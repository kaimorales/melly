import type { ReaderExercise } from './reader-exercise';
import type { Assessment } from './knowledge-api';
import { backend } from './backend';
import type { AnnotationRegion, NoteMarks, AttemptDraft, DueQuestion, NoteCursor, NoteInput, NotePage, NoteSummary, Review, ReviewInput, StudyNote, StudySource } from './study-types';

export const study = {
  annotations: (projectId:string,kind:StudySource['kind'],sourceId:string,region:AnnotationRegion,offset=0) =>
    backend.invoke<NoteMarks>('study_annotations',{projectId,kind,sourceId,region,offset}),
  exportMarkdown: (projectId: string) => backend.invoke<boolean>('study_export_markdown', {projectId}),
  notes: (projectId: string, queryText = '', before: NoteCursor | null = null) => backend.invoke<NotePage>('study_notes', { projectId, queryText, before }),
  note: (projectId: string, noteId: string) => backend.invoke<StudyNote>('study_note', { projectId, noteId }),
  save: (projectId: string, input: NoteInput) => backend.invoke<StudyNote>('study_save_note', { projectId, input }),
  keepForReview: (projectId: string, input: NoteInput, attemptId: string) =>
    backend.invoke<StudyNote>('study_save_note', { projectId, input, afterAttempt: attemptId }),
  remove: (projectId: string, noteId: string, version: number) => backend.invoke<void>('study_delete_note', { projectId, noteId, version }),
  suggestions: (projectId: string, noteId: string, queryText: string) => backend.invoke<StudySource[]>('study_suggestions', { projectId, noteId, queryText }),
  link: (projectId: string, noteId: string, target: StudySource) => backend.invoke<void>('study_link', { projectId, noteId, target }),
  unlink: (projectId: string, noteId: string, target: StudySource) => backend.invoke<void>('study_unlink', { projectId, noteId, target }),
  backlinks: (projectId: string, source: StudySource) => backend.invoke<NoteSummary[]>('study_backlinks', { projectId, source }),
  due: (projectId: string) => backend.invoke<DueQuestion[]>('study_due', { projectId }),
  grade: (projectId: string, noteId: string, input: ReviewInput) => backend.invoke<StudyNote>('study_review', { projectId, noteId, input }),
  history: (projectId: string, noteId: string) => backend.invoke<Review[]>('study_history', { projectId, noteId }),
  practice: (projectId:string,noteId:string) => backend.invoke<{note:StudyNote;draft:AttemptDraft|null;exercise:Omit<ReaderExercise,'hint'>|null}>('study_practice_material',{projectId,noteId}),
  draft: (projectId: string, noteId: string) => backend.invoke<AttemptDraft | null>('study_attempt_draft', { projectId, noteId }),
  saveDraft: (projectId: string, noteId: string, version: number, draft: AttemptDraft, evidence?: Assessment) => backend.invoke<void>('study_save_draft', { projectId, noteId, version, draft, evidence }),
};

export function studyChanged(projectId: string) {
  window.dispatchEvent(new CustomEvent('study-changed', { detail: projectId }));
}

export function onStudyChanged(projectId: string, callback: () => void) {
  const listen = (event: Event) => { if ((event as CustomEvent<string>).detail === projectId) callback(); };
  window.addEventListener('study-changed', listen);
  return () => window.removeEventListener('study-changed', listen);
}
