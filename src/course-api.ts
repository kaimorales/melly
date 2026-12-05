import { backend } from './backend';
import type { ProviderView } from './types';

export interface Course {
  id: string;
  title: string;
  goal: string;
  examDate: string | null;
  minutes: number | null;
}
export const courseApi = {
  chooseMaterials: (ticket?: string) =>
    backend.invoke<{ ticket: string; names: string[] } | null>('course_choose_materials', { ticket }),
  list: () => backend.invoke<Course[]>('courses'),
  save: (item: Course, create: boolean) => backend.invoke<Course>('save_course', { item, create }),
  open: (projectId: string) => backend.invoke<void>('open_course', { projectId }),
};
export function isLocalTutor(provider: ProviderView) {
  if (provider.id === 'ollama-local' || provider.id === 'mock') return true;
  if (!provider.id.startsWith('compatible:')) return false;
  try {
    const host = new URL(provider.connection.baseUrl).hostname;
    return /^127(?:\.\d{1,3}){3}$/.test(host) || host === '[::1]';
  } catch {
    return false;
  }
}
