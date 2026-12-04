import { useRef, useState } from 'react';
import { libraryHome, needsLibraryProject, type LibraryLocation, type LibraryPage } from './learning-navigation';

export function useLibraryNavigation() {
  const [history, setHistory] = useState<LibraryLocation[]>([libraryHome(null)]);
  const [origin, setOrigin] = useState<'chat' | 'settings'>('chat');
  const opener = useRef<{element:HTMLElement; label:string | null; messageId?:string} | null>(null);
  const current = history[history.length - 1];
  function open(projectId: string | null, page: LibraryPage, from: 'chat' | 'settings') {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? {
      element:active, label:active.getAttribute('aria-label'), messageId:active.closest('[id^="message-"]')?.id,
    } : null;
    setOrigin(from); setHistory([{projectId,page}]);
  }
  function visit(page: LibraryPage) {
    setHistory(previous => [...previous.slice(-49), {...previous[previous.length - 1],page}]);
  }
  function replace(page: LibraryPage) {
    setHistory(previous => [...previous.slice(0,-1), {...previous[previous.length - 1],page}]);
  }
  function project(projectId: string | null, expected?: LibraryLocation) {
    setHistory(previous => {
      const currentLocation = previous[previous.length - 1];
      if (expected && currentLocation !== expected) return previous;
      const {page,projectId: before} = currentLocation;
      // Choosing a project for an action also scopes its return trip and any wiki passage.
      if (before || !projectId || !needsLibraryProject(page)) return [libraryHome(projectId)];
      // The reader's project picker is a temporary step. Return directly to the
      // saved section so the following Back still leaves the article.
      const prior = previous.at(-2)?.page;
      const keep = page.screen === 'reader' && page.chooseProject && prior?.screen === 'reader' &&
        prior.source.id === page.source.id && prior.source.kind === page.source.kind
        ? previous.slice(0,-1) : previous;
      return keep.map(location => ({...location, projectId}));
    });
  }
  function back(exit: (view: 'chat'|'settings') => void) {
    if (history.length > 1) setHistory(previous => previous.length > 1 ? previous.slice(0,-1) : previous);
    else {
      const previous = opener.current;
      exit(origin);
      requestAnimationFrame(() => {
        const message = previous?.messageId ? document.getElementById(previous.messageId) : null;
        const selector = previous?.label ? '[aria-label="' + CSS.escape(previous.label) + '"]' : '';
        const candidates = [
          previous?.element, selector && (message || document).querySelector<HTMLElement>(selector),
          origin === 'chat' ? document.querySelector<HTMLElement>('textarea[aria-label="Message"]') :
            document.querySelector<HTMLElement>('button[aria-label="Back to chat"]'),
        ];
        const target = candidates.find(candidate => candidate && candidate.isConnected && candidate.getClientRects().length);
        if (target) target.focus({preventScroll:true});
      });
    }
  }
  return {current, open, visit, replace, project, back};
}
