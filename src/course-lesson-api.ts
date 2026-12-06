import { backend } from './backend';
import type { StudySource } from './study-types';

export type LessonStage = 'diagnostic' | 'teach' | 'practice' | 'transfer' | 'complete' | 'review';
export type LessonAction =
  'consult' | 'answer' | 'hint' | 'example' | 'reveal' | 'continue' | 'skip' | 'review' | 'revise';
export type LessonVerdict = 'correct' | 'partial' | 'incorrect' | 'uncertain';

export interface LessonView {
  label?: string;
  exampleHelp?: string | null;
  examPractice?: boolean;
  sourceScope?: { fileId: string; page?: number | null };
  followups: Array<{ question: string; text: string; sources: StudySource[] }>;
  id: string;
  concept: string;
  stage: LessonStage;
  exerciseId: string;
  question: string | null;
  explanation: string | null;
  workedExample: string | null;
  hint: string | null;
  solution: string | null;
  firstAnswer: string | null;
  revision: string | null;
  assisted: boolean;
  feedback: string | null;
  verdict: LessonVerdict | null;
  needsGrade: boolean;
  needsFreshReview: boolean;
  sources: StudySource[];
  dueAt: number | null;
  providerId: string;
  modelId: string;
}
export interface CourseProgress {
  concepts: Array<{
    name: string;
    label?: string;
    demonstrated?: boolean;
    mastered?: boolean;
    state: 'upcoming' | 'learning' | 'demonstrated' | 'retained' | 'review-due';
    dueAt: number | null;
    attempts: number;
    sessionId: string | null;
  }>;
  nextConcept: string | null;
  dueCount: number;
}
export const lesson = {
  view: (projectId: string, concept: string, scope?: LessonView['sourceScope'], remember = false) =>
    backend.invoke<LessonView | null>('course_lesson', { projectId, concept, scope, remember }),
  progress: (projectId: string) => backend.invoke<CourseProgress>('course_progress', { projectId }),
  action: (projectId: string, sessionId: string, exerciseId: string, action: LessonAction, answer?: string) =>
    backend.invoke<LessonView>('course_lesson_action', {
      projectId,
      sessionId,
      exerciseId,
      action,
      answer,
    }),
};
