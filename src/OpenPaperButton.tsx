import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { ProjectFile } from './ProjectFiles';

export function OpenPaperButton({projectId, onOpen, label = 'Open a paper…'}: {
  projectId: string; onOpen: (file: ProjectFile) => void; label?: string;
}) {
  const alive = useRef(false);
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  async function choose() {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try {
      const file = await backend.invoke<ProjectFile | null>('import_project_file', {folderId:projectId});
      if (file && alive.current) onOpen(file);
    } catch (reason) { if (alive.current) setError(String(reason)); }
    finally { pending.current = false; if (alive.current) setBusy(false); }
  }
  return <><button className="button" disabled={busy} onClick={() => void choose()}>{busy ? 'Opening…' : label}</button>
    {error && <p className="dialog-error" role="alert">{error}</p>}</>;
}
