import { useState } from 'react';
import { libraryHome, type LibraryLocation, type LibraryPage } from './learning-navigation';

export function useLibraryNavigation() {
  const [history, setHistory] = useState<LibraryLocation[]>([libraryHome(null)]);
  const [origin, setOrigin] = useState<'chat' | 'settings'>('chat');
  const current = history[history.length - 1];
  function open(projectId: string | null, page: LibraryPage, from: 'chat' | 'settings') {
    setOrigin(from); setHistory([{projectId,page}]);
  }
  function visit(page: LibraryPage) {
    setHistory(previous => [...previous.slice(-49), {...previous[previous.length - 1],page}]);
  }
  function replace(page: LibraryPage) {
    setHistory(previous => [...previous.slice(0,-1), {...previous[previous.length - 1],page}]);
  }
  function project(projectId: string | null) {
    setHistory(previous => {
      const {page,projectId: before} = previous[previous.length - 1];
      const choosingForWiki = !before && (page.screen === 'capture' || page.screen === 'connections') && page.source.kind === 'wiki';
      return choosingForWiki ? [...previous.slice(0,-1),{projectId,page}] : [libraryHome(projectId)];
    });
  }
  function back(exit: (view: 'chat'|'settings') => void) {
    if (history.length > 1) setHistory(previous => previous.slice(0,-1));
    else exit(origin);
  }
  return {current, open, visit, replace, project, back};
}
