import { useEffect, useRef, useState } from 'react';
import { onStudyChanged, study } from './study-api';
import { StudyCapture } from './StudyCapture';
import { StudyPractice } from './StudyPractice';
import { StudyNoteDetail } from './StudyNoteDetail';
import type { DueQuestion, NotePage, NoteSummary, StudyNote, StudySource } from './study-types';
import './study.css';

export { StudyCapture } from './StudyCapture';
export type { StudySource } from './study-types';

interface PanelProps {
  projectId: string;
  onMap?: (note: StudyNote) => void;
  onOpenNote?: (id: string) => void;
  onOpenSource: (source: StudySource) => void;
  onAsk?: (source: StudySource, question: string) => void;
  onNewExample?: (source:StudySource) => void;
  onClose?: () => void;
  initialNoteId?: string | null;
  initialView?: 'notes' | 'review';
}
type Screen = { view: 'notes' | 'new' | 'review' } | { view: 'detail' | 'practice'; id: string };

export function StudyPanel(props: PanelProps) {
  return <Panel key={[props.projectId, props.initialNoteId, props.initialView].join('/')} {...props} />;
}

function Panel({ projectId, initialNoteId, initialView, onOpenSource, onOpenNote, onAsk, onClose, onMap, onNewExample }: PanelProps) {
  const [screen, setScreen] = useState<Screen>(() => initialNoteId ? {view:'detail',id:initialNoteId} : {view:initialView ?? 'notes'});
  const [search, setSearch] = useState('');
  const [page, setPage] = useState<NotePage | null>(null);
  const [due, setDue] = useState<DueQuestion[] | null>(null);
  const [error, setError] = useState('');
  const [dueError,setDueError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const generation = useRef(0);
  const paging = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState(false);
  const exportPending = useRef(false);
  const exportNotes = async () => {
    if (exportPending.current) return;
    exportPending.current = true; setExporting(true); setExported(false); setError('');
    try { setExported(await study.exportMarkdown(projectId)); }
    catch (reason) { setError(String(reason)); }
    finally { exportPending.current = false; setExporting(false); }
  };
  useEffect(() => onStudyChanged(projectId, () => setRefresh(n => n + 1)), [projectId]);
  useEffect(() => {
    let live = true; setDue(null); setDueError('');
    study.due(projectId).then(rows => { if (live) setDue(rows); }).catch(reason => { if (live) setDueError(String(reason)); });
    return () => { live = false; };
  }, [projectId, refresh, screen.view]);
  useEffect(() => {
    const current = ++generation.current;
    paging.current = false; setLoadingMore(false);
    setPage(null); setError('');
    const timer = window.setTimeout(() => {
      void study.notes(projectId, search).then(result => { if (generation.current === current) setPage(result); })
        .catch(reason => { if (generation.current === current) setError(String(reason)); });
    }, search ? 120 : 0);
    return () => { ++generation.current; window.clearTimeout(timer); };
  }, [projectId, search, refresh]);
  const more = async () => {
    if (!page?.next || paging.current) return;
    const current = generation.current; paging.current = true; setLoadingMore(true);
    try {
      const following = await study.notes(projectId,search,page.next);
      if (generation.current === current) setPage(previous => ({items:[...(previous?.items || []), ...following.items],next:following.next}));
    } catch (reason) { if (generation.current === current) setError(String(reason)); }
    finally { if (generation.current === current) { paging.current = false; setLoadingMore(false); } }
  };
  const openNote = (id: string) => {
    setScreen({view:'detail',id});
    if (id !== initialNoteId) onOpenNote?.(id);
  };
  if (screen.view === 'new') return <StudyCapture projectId={projectId} source={null} onClose={() => setScreen({view:'notes'})} onSaved={n => { setScreen({view:'notes'}); openNote(n.id); }} />;
  if (screen.view === 'detail') return <StudyNoteDetail onMap={onMap} key={screen.id} noteId={screen.id} projectId={projectId} onOpen={onOpenSource} backLabel={initialNoteId && onClose ? 'Back' : 'All notes'}
    onPractice={() => setScreen({view:'practice',id:screen.id})} onBack={initialNoteId && onClose ? onClose : () => setScreen({view:'notes'})} />;
  if (screen.view === 'practice') return <StudyPractice onNewExample={onNewExample} onAsk={onAsk} key={screen.id} noteId={screen.id} projectId={projectId}
    onBack={() => setScreen({view:'notes'})} onNext={() => setScreen({view:'review'})} />;
  return <section className="study-surface" aria-label="Project study notes">
    {onClose && <div className="study-toolbar"><button className="text-action" onClick={onClose}>Back</button></div>}
    <div className="study-heading-row"><h2>Notes and practice</h2><div className="study-inline"><button className="text-action" disabled={exporting} onClick={() => { void exportNotes(); }}>{exporting ? 'Exporting…' : 'Export notes…'}</button><button className="button" onClick={() => setScreen({view:'new'})}>New note</button></div></div>
    {exported && <p role="status" className="study-muted">Notes exported to Markdown.</p>}
    <div className="study-tabs" role="group" aria-label="Study views">
      <button aria-pressed={screen.view==='notes'} onClick={() => setScreen({view:'notes'})}>Notes</button>
      <button aria-pressed={screen.view==='review'} onClick={() => setScreen({view:'review'})}>Review{due?.length ? ' · '+due.length : ''}</button>
    </div>
    {(error || dueError) && <p className="dialog-error" role="alert">{error || dueError}</p>}
    {screen.view==='notes' ? <>
      <input type="search" className="study-search" aria-label="Find a note" value={search} maxLength={128} placeholder="Find a note or passage…" onChange={e => setSearch(e.target.value)} />
      {!page && !error && <p className="study-muted" role="status">Finding notes…</p>}
      {page && page.items.map(n => <button className="study-list-row" key={n.id} onClick={() => openNote(n.id)}>
        <span>{n.body || n.question}</span><small>{n.title}</small></button>)}
      {page && !page.items.length && <p className="study-muted">{search ? 'No matching notes.' : 'Write your first note here or save one from a passage.'}</p>}
      {page?.next && <button className="text-action" disabled={loadingMore} onClick={() => { void more(); }}>{loadingMore ? 'Loading…' : 'Show more notes'}</button>}
    </> : <>
      <h3>Ready to practice</h3>
      {due === null ? !dueError && <p className="study-muted" role="status">Finding due questions…</p> : due.length ? due.map(q => <button className="study-list-row" key={q.id} onClick={() => setScreen({view:'practice',id:q.id})}>
        <span>{q.question}</span><small>Try it yourself</small></button>) : <p className="study-muted">You’re caught up. Add a question to a note to practice it here.</p>}
    </>}
  </section>;
}

export function StudyBacklinks({ projectId, source, onOpenNote }: { projectId: string; source: StudySource; onOpenNote: (id: string) => void }) {
  const [notes, setNotes] = useState<NoteSummary[] | null>(null);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const { kind, id, locator, quote } = source;
  useEffect(() => onStudyChanged(projectId, () => setRevision(i => i + 1)), [projectId]);
  useEffect(() => {
    let alive = true; setNotes(null); setError('');
    study.backlinks(projectId,{kind,id,locator,title:'',quote}).then(rows => { if (alive) setNotes(rows); }).catch(reason => { if (alive) setError(String(reason)); });
    return () => { alive = false; };
  }, [projectId, kind, id, locator, quote, revision]);
  if (error) return <p role="alert" className="dialog-error">{error}</p>;
  if (!notes) return <p className="study-muted" role="status">Finding linked notes…</p>;
  if (!notes.length) return <p className="study-muted">No notes linked to this passage yet.</p>;
  return <section className="study-backlinks"><h3>Notes linked here</h3>
    {notes.map(n => <button className="study-list-row" key={n.id} onClick={() => onOpenNote(n.id)}>
      <span>{n.body || n.question}</span><small>{n.title}</small></button>)}</section>;
}
