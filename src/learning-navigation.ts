import type { LearningSource, LearningTarget } from './learning-source';
import type { WikiPackLocation } from './wiki-types';

export type LibraryPage =
  | { screen: 'home'; query?: string }
  | { screen: 'wiki'; packId?: string; query?: string }
  | ({ screen: 'packs' } & WikiPackLocation)
  | { screen: 'map'; focus?: string; source?: LearningSource; noteId?: string }
  | { screen: 'lecture' }
  | { screen: 'files' }
  | { screen: 'reader'; source: LearningTarget; newExample?: boolean; chooseProject?: boolean }
  | { screen: 'notes'; noteId?: string; tab?: 'notes' | 'review' }
  | { screen: 'capture'; source: LearningSource; mode: 'note' | 'practice' }
  | { screen: 'connections'; source: LearningSource };

export interface LibraryLocation {
  projectId: string | null;
  page: LibraryPage;
}

export function needsLibraryProject(page: LibraryPage) {
  return page.screen === 'files' || page.screen === 'notes' || page.screen === 'map' ||
    page.screen === 'lecture' || page.screen === 'capture' || page.screen === 'connections' ||
    (page.screen === 'reader' && !!page.chooseProject);
}

export const libraryHome = (projectId: string | null): LibraryLocation => ({
  projectId, page: { screen: 'home' },
});
