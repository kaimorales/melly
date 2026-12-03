import type { LearningSource, LearningTarget } from './learning-source';

export type LibraryPage =
  | { screen: 'home'; query?: string }
  | { screen: 'wiki' | 'packs' }
  | { screen: 'reader'; source: LearningTarget }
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
