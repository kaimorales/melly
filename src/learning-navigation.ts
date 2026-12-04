import type { LearningSource, LearningTarget } from './learning-source';

export type LibraryPage =
  | { screen: 'home'; query?: string }
  | { screen: 'wiki'; packId?: string; query?: string }
  | { screen: 'packs'; query?: string }
  | { screen: 'map'; focus?: string; source?: LearningSource; noteId?: string }
  | { screen: 'lecture' }
  | { screen: 'reader'; source: LearningTarget; newExample?: boolean }
  | { screen: 'notes'; noteId?: string; tab?: 'notes' | 'review' }
  | { screen: 'capture'; source: LearningSource; mode: 'note' | 'practice' }
  | { screen: 'connections'; source: LearningSource };

export interface LibraryLocation {
  projectId: string | null;
  page: LibraryPage;
}

export const libraryHome = (projectId: string | null): LibraryLocation => ({
  projectId, page: { screen: 'home' },
});
