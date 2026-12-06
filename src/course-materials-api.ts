import { backend } from './backend';
import type { ProjectFile } from './ProjectFiles';
import type { StudySource } from './study-types';

export const materialRoles = {
  syllabus: 'Syllabus',
  slides: 'Lecture slides',
  notes: 'Class notes',
  reading: 'Textbook or reading',
  practice: 'Practice problems',
  answer_key: 'Answer key (hidden from tutor)',
  disputed: 'Skip for tutor',
} as const;
export type MaterialRole = keyof typeof materialRoles;
export interface CourseMaterial {
  file: ProjectFile;
  role: MaterialRole;
  warning: string;
  answerContent: boolean;
  indexedPassages: number;
}
export interface MaterialStudyTarget {
  fileId: string;
  title: string;
  page?: number;
}
export function canStudyMaterial(material: CourseMaterial) {
  return (
    material.indexedPassages > 0 &&
    !material.answerContent &&
    material.role !== 'answer_key' &&
    material.role !== 'disputed'
  );
}
export interface CourseGuidance {
  kind: 'assessment' | 'prerequisite';
  source: StudySource;
}
export interface OutlineItem {
  name: string;
  sourceId: string | null;
}
export interface CourseImportResult {
  name: string;
  fileId: string | null;
  status: 'added' | 'duplicate' | 'failed';
  detail: string;
}
export interface CourseImportState {
  projectId: string;
  openFileId?: string;
  busy: boolean;
  progress: string;
  results: CourseImportResult[];
  error: string;
}
export interface ImportProgress {
  projectId: string;
  name: string;
  index: number;
  total: number;
  page?: number;
  pages?: number;
}
export const materialsApi = {
  pending: (projectId: string) => backend.invoke<number | null>('course_import_pending', { projectId }),
  guidance: (projectId: string) => backend.invoke<CourseGuidance[]>('course_guidance', { projectId }),
  list: (projectId: string) => backend.invoke<CourseMaterial[]>('course_materials', { projectId }),
  add: (projectId: string, ticket?: string) =>
    backend.invoke<CourseImportResult[]>('course_import_materials', { projectId, ticket }),
  role: (projectId: string, fileId: string, role: MaterialRole) =>
    backend.invoke<void>('course_material_role', { projectId, fileId, role }),
  remove: (projectId: string, fileId: string) =>
    backend.invoke<void>('course_remove_material', { projectId, fileId }),
  open: (projectId: string, sourceId?: string, source?: StudySource) =>
    backend.invoke<StudySource>('course_open_source', { projectId, sourceId, source }),
  original: (projectId: string, fileId: string) =>
    backend.invoke<void>('course_open_original', { projectId, fileId }),
  outline: (projectId: string) => backend.invoke<OutlineItem[]>('course_outline', { projectId }),
  save: (projectId: string, items: OutlineItem[]) =>
    backend.invoke<void>('course_set_outline', { projectId, items }),
};
