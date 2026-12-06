import { backend } from './backend';
import type { TutorRequest } from './course-tutor-api';
import type { StudySource } from './study-types';

export interface PlanNode {
  id: string;
  concept: string;
  label: string;
  parentId: string | null;
  prerequisiteIds: string[];
  sources: StudySource[];
  origin: 'course' | 'learner' | 'material';
}
export interface CoursePlan {
  revision: string;
  nodes: PlanNode[];
  canUndo: boolean;
  changeSummary: string | null;
}
export type PlanEdit =
  | { kind: 'rename'; id: string; label: string }
  | { kind: 'move'; id: string; parentId: string | null; beforeId: string | null }
  | { kind: 'setPrerequisites'; id: string; prerequisiteIds: string[] }
  | {
      kind: 'add';
      id: string;
      label: string;
      parentId: string | null;
      beforeId: string | null;
      prerequisiteIds: string[];
      sources?: StudySource[];
    }
  | { kind: 'remove'; id: string };
export interface PlanSuggestion {
  text: string;
  expectedRevision: string;
  edits: PlanEdit[];
  preview: CoursePlan;
}
export interface AgendaItem {
  concept: string;
  skillId: string | null;
  sessionId: string | null;
  kind: 'review' | 'rehearse' | 'resume' | 'learn';
  minutes: number;
  dueAt: number | null;
  demonstrated: boolean;
  mastered: boolean;
  reason: string;
}
export interface ExamAgenda {
  examDate: string | null;
  daysUntilExam: number | null;
  dailyMinutes: number;
  scheduledMinutes: number;
  dueCount: number;
  uncoveredCount: number;
  items: AgendaItem[];
}
export const planApi = {
  get: (projectId: string) => backend.invoke<CoursePlan>('course_study_plan', { projectId }),
  agenda: (courseId: string) => {
    const now = new Date();
    const today = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
    return backend.invoke<ExamAgenda>('course_exam_agenda', {
      courseId,
      today,
      timeZoneOffset: now.getTimezoneOffset(),
    });
  },
  apply: (projectId: string, expectedRevision: string, edits: PlanEdit[]) =>
    backend.invoke<CoursePlan>('course_apply_plan', { projectId, expectedRevision, edits }),
  undo: (projectId: string, expectedRevision: string) =>
    backend.invoke<CoursePlan>('course_undo_plan', { projectId, expectedRevision }),
  ask: ({ courseId, ...route }: TutorRequest, question: string) =>
    backend.invoke<PlanSuggestion>('course_plan_tutor', { courseId, question, route }),
};
