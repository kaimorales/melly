import { useRef, useState, type FormEvent } from 'react';
import { Icon } from './icons';
import type { Folder } from './types';
import type { LibraryPage } from './learning-navigation';

function destinationTitle(page: LibraryPage) {
  switch (page.screen) {
    case 'files': return 'Papers and files';
    case 'lecture': return 'Lecture capture';
    case 'reader': return page.source.title || 'Study this article';
    case 'map': return 'Knowledge map';
    case 'notes': return page.tab === 'review' ? 'Practice' : 'Notes and connections';
    case 'capture': return page.mode === 'practice' ? 'Practice this passage' : 'Write a note';
    default: return 'Connections';
  }
}

export function LibraryProjectPicker({page, folders, onBack, onProject, onCreate, onNew}: {
  page: LibraryPage; folders: Folder[]; onBack: () => void; onProject: (id: string) => void;
  onCreate: (name: string) => Promise<void>; onNew: () => void;
}) {
  const [name, setName] = useState('My library');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !name.trim()) return;
    submitting.current = true; setBusy(true); setError('');
    try { await onCreate(name.trim()); }
    catch (reason) { setError(String(reason)); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <div className="library-scroll"><section className="library-page" aria-label="Choose a project">
    <button className="library-back text-action" onClick={onBack}><Icon name="chevron"/>Back</button>
    <h2>{destinationTitle(page)}</h2>
    <p className="library-empty">{folders.length ? 'Choose the project you want to use.' : 'Create a project to keep your files, notes, and practice together.'}</p>
    {folders.length ? <>
      <div className="library-projects">{folders.map((folder,i) => <button data-library-entry={i === 0 ? true : undefined} key={folder.id} className="library-row" onClick={() => onProject(folder.id)}>
        <Icon name="folder"/><span>{folder.title}</span><Icon name="chevron"/>
      </button>)}</div>
      <button className="text-action" onClick={onNew}>Create a project…</button>
    </> : <form className="library-new-project" onSubmit={submit}>
      <label className="field">Project name<input data-library-entry required maxLength={180} value={name} disabled={busy}
        onFocus={e => { if (e.currentTarget.value === 'My library') e.currentTarget.select(); }}
        onChange={e => setName(e.target.value)} /></label>
      <button className="button primary" disabled={!name.trim() || busy}>{busy ? 'Creating…' : 'Create project'}</button>
      {error && <p className="dialog-error" role="alert">{error}</p>}
    </form>}
  </section></div>;
}
