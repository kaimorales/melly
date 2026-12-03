import { useEffect, useState, type ComponentProps } from 'react';
import type LearningWorkspace from './LearningWorkspace';

type Workspace = typeof LearningWorkspace;
let loaded: Workspace | undefined;
let pending: Promise<Workspace> | undefined;

function loadWorkspace() {
  pending ??= import('./LearningWorkspace').then(module => {
    loaded = module.default;
    return loaded;
  }).catch(reason => { pending = undefined; throw reason; });
  return pending;
}

export function prepareLibrary() {
  void loadWorkspace().catch(() => { /* Opening the library displays errors and offers retry. */ });
}

export function LibraryEntry(props: ComponentProps<Workspace>) {
  const [component, setComponent] = useState<Workspace | undefined>(() => loaded);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (component) return;
    let current = true;
    loadWorkspace().then(workspace => { if (current) setComponent(() => workspace); })
      .catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [component, attempt]);
  const View = component;
  if (View) return <View {...props} />;
  if (error) return <div className="loading-state"><div role="alert">{error}<br />
    <button className="text-action" onClick={() => { setError(''); setAttempt(n => n + 1); }}>Try again</button>
  </div></div>;
  return <div className="loading-state" role="status">Opening library…</div>;
}
