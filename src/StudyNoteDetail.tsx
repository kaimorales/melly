import { useEffect, useRef, useState } from 'react';
import { study, studyChanged } from './study-api';
import { describeLocation, scheduleLabel, type Review, type StudyNote, type StudySource } from './study-types';
import { StudyCapture } from './StudyCapture';
import { StudyConnections } from './StudyConnections';

export function PassageLink({ source, onOpen }: { source: StudySource; onOpen: (s: StudySource) => void }) {
  return <button className="study-source-link" onClick={() => onOpen(source)}>
    <strong>{source.title}</strong><span>{describeLocation(source)}</span>
  </button>;
}

interface Props { onMap?: (note: StudyNote) => void; backLabel: string; projectId: string; noteId: string; onOpen: (source: StudySource) => void; onBack: () => void; onPractice: () => void }
export function StudyNoteDetail({ projectId, noteId, onOpen, onBack, onPractice, backLabel, onMap }: Props) {
  const [note, setNote] = useState<StudyNote | null>(null);
  const [history, setHistory] = useState<Review[]>([]);
  const [suggestions, setSuggestions] = useState<StudySource[] | null>(null);
  const activeSearch = useRef(0);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const mounted = useRef(true);
  const locked = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    Promise.all([study.note(projectId,noteId), study.history(projectId,noteId)]).then(([n, reviews]) => {
      if (current) { setNote(n); setHistory(reviews); }
    }).catch(reason => { if (current) setError(String(reason)); });
    return () => { current = false; };
  }, [projectId, noteId, revision]);
  useEffect(() => {
    const request = ++activeSearch.current;
    setSuggestions(null);
    const timer = window.setTimeout(() => {
      void study.suggestions(projectId, noteId, query).then(items => {
        if (request === activeSearch.current) setSuggestions(items);
      }).catch(reason => { if (request === activeSearch.current) { setSuggestions([]); setError(String(reason)); } });
    }, query ? 150 : 0);
    return () => { ++activeSearch.current; window.clearTimeout(timer); };
  }, [projectId, noteId, query, revision]);
  const mutate = async (work: () => Promise<void>, remove = false) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try {
      await work(); studyChanged(projectId);
      if (mounted.current) { if (remove) onBack(); else setRevision(n => n + 1); }
    } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  if (editing && note) return <StudyCapture projectId={projectId} source={note.source} existing={note}
    onClose={() => setEditing(false)} onSaved={saved => { setNote(saved); setEditing(false); setRevision(r => r + 1); }} />;
  return <section className="study-surface" aria-label="Note and connections">
    <div className="study-toolbar"><button className="text-action" onClick={onBack}>{backLabel}</button>
      {note && <button className="text-action" onClick={() => setEditing(true)}>Edit note</button>}</div>
    {error && <p className="dialog-error" role="alert">{error}</p>}
    {!note ? !error && <p role="status">Opening note…</p> : <>
      <h2>{note.body ? 'Your note' : 'Your question'}</h2><p className="study-lead">{note.body || note.question}</p>
      {onMap && <button className="text-action" onClick={() => onMap(note)}>Link to a concept</button>}
      <StudyConnections note={note} busy={busy} onOpen={onOpen} onRemove={source => { void mutate(() => study.unlink(projectId,noteId,source)); }} />
      {note.question && <section className="study-block"><h3>Recall question</h3><p>{note.question}</p>
        <div className="study-inline"><button className="button" onClick={onPractice}>Practice now</button>
          {note.dueAt && <small>{scheduleLabel(note.dueAt)}</small>}</div></section>}
      <section className="study-block"><h3>Related project passages</h3>
        <input className="study-search" type="search" value={query} onChange={e => { ++activeSearch.current; setSuggestions(null); setQuery(e.target.value); }} maxLength={128} aria-label="Find a related passage" placeholder="Search project files…" />
        {suggestions === null ? <p role="status" className="study-muted">Searching…</p> : suggestions.length ? suggestions.map((s, i) => <article className="study-suggestion" key={JSON.stringify([s.id,s.locator,s.quote])}>
          <PassageLink source={s} onOpen={onOpen} /><blockquote className="study-quotation">{s.quote}</blockquote>
          <button className="button" disabled={busy} aria-label={'Connect passage ' + (i + 1)} onClick={() => { void mutate(() => study.link(projectId,noteId,s)); }}>Connect passage</button>
        </article>) : <p className="study-muted">No matching passages in this project.</p>}
      </section>
      {history.length > 0 && <details className="study-block"><summary>Practice history ({history.length})</summary>
        {history.map(r => <article className="study-attempt" key={r.id}><small>{new Date(r.reviewedAt).toLocaleDateString()} · self-rated {r.rating}{r.usedHint ? ' · used a hint' : ''}</small>
          {r.context?.firstAnswer ? <><p>{r.context.question}</p><strong>First answer</strong><p>{r.context.firstAnswer}</p>
            {r.answer !== r.context.firstAnswer && <><strong>After comparison</strong><p>{r.answer}</p></>}</> : <p>{r.answer}</p>}
        </article>)}</details>}
      {deleting ? <div className="study-block" role="group" aria-label="Confirm delete">
        <p>Delete this note, its connections, and its practice history?</p><div className="study-inline">
          <button className="button" disabled={busy} onClick={() => setDeleting(false)}>Keep note</button>
          <button className="button danger" disabled={busy} onClick={() => { void mutate(() => study.remove(projectId,noteId,note.version), true); }}>Delete note</button></div></div> :
        <button className="text-action study-remove" onClick={() => setDeleting(true)}>Delete note…</button>}
    </>}
  </section>;
}
