import { backend } from './backend';
import type { ProjectFile } from './ProjectFiles';
import type { TutorRequest } from './course-tutor-api';

export const CHAPTER_MS = 5 * 60 * 1000;

export interface LectureNote {
  id: string;
  positionMs: number;
  body: string;
}
export interface Caption {
  startMs: number;
  endMs: number;
  text: string;
}
export interface LectureTranscript {
  file: ProjectFile;
  cues: Caption[];
  text: string | null;
}
export interface Lecture {
  file: ProjectFile;
  audio: boolean;
  positionMs: number;
  notes: LectureNote[];
  transcript: LectureTranscript | null;
  transcriptError: string | null;
}
export interface LectureReference {
  kind: 'transcript' | 'note';
  startMs: number | null;
  endMs: number | null;
  text: string;
}
export interface LectureRecall {
  question: string;
  check: string;
  sources: LectureReference[];
}

export function isLectureRecording(name: string) {
  return /\.(mp4|m4v|mov|webm|mp3|m4a|aac|wav|aiff?)$/i.test(name);
}

export function isTimedTranscript(name: string) {
  return /\.(vtt|srt)$/i.test(name);
}

export function timeLocator(locator: string) {
  const match = /^time:(\d+)-(\d+)$/.exec(locator);
  if (match) return { startMs: Number(match[1]), endMs: Number(match[2]) };
}

export function formatLectureTime(milliseconds: number) {
  const seconds = Math.floor(milliseconds / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const last = String(seconds % 60).padStart(2, '0');
  return hours ? hours + ':' + String(minutes).padStart(2, '0') + ':' + last : minutes + ':' + last;
}

export const lectureApi = {
  load: (projectId: string, fileId: string) => backend.invoke<Lecture>('course_lecture', { projectId, fileId }),
  savePosition: (projectId: string, fileId: string, positionMs: number) =>
    backend.invoke<void>('course_save_lecture_position', { projectId, fileId, positionMs }),
  addNote: (projectId: string, fileId: string, positionMs: number, body: string) =>
    backend.invoke<LectureNote>('course_add_lecture_note', { projectId, fileId, positionMs, body }),
  removeNote: (projectId: string, fileId: string, noteId: string) =>
    backend.invoke<void>('course_remove_lecture_note', { projectId, fileId, noteId }),
  attach: (projectId: string, fileId: string) =>
    backend.invoke<LectureTranscript | null>('course_attach_lecture_transcript', { projectId, fileId }),
  transcript: (projectId: string, fileId: string) =>
    backend.invoke<{ transcript: LectureTranscript; lecture: ProjectFile | null }>('course_lecture_transcript', {
      projectId, fileId,
    }),
  recallSources: (projectId: string, fileId: string, positionMs: number) =>
    backend.invoke<LectureReference[]>('course_lecture_recall_sources', { projectId, fileId, positionMs }),
  tutorRecall: (input: TutorRequest, fileId: string, positionMs: number) => {
    const { courseId, ...route } = input;
    return backend.invoke<LectureRecall>('course_tutor_lecture_recall', { courseId, fileId, positionMs, route });
  },
  mediaUrl: (projectId: string, fileId: string) =>
    'lecture://localhost/' + encodeURIComponent(projectId) + '/' + encodeURIComponent(fileId),
};
