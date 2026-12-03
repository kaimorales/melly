import { useEffect, useRef, useState, type FormEvent } from 'react';
import { study, studyChanged } from './study-api';
import { describeLocation, type StudyNote, type StudySource } from './study-types';
import './study.css';

interface CaptureProps {
  projectId: string;
  source: StudySource | null;
  onSaved: (note: StudyNote) => void;
  onClose: () => void;
  initialMode?: 'practice' | 'note';
  existing?: StudyNote;
}

export function StudyCapture(props: CaptureProps) {
  const key = [props.projectId, props.source?.kind, props.source?.id, props.source?.locator, props.source?.quote, props.existing?.id].join('\0');
  return <CaptureForm key={key} {...props} />;
}

function CaptureForm({ projectId, source, existing, onSaved, onClose, initialMode = 'note' }: CaptureProps) {
  const [id] = useState(() => existing?.id ?? crypto.randomUUID());
  const [body, setBody] = useState(existing?.body ?? '');
  const [question, setQuestion] = useState(existing?.question ?? '');
  const [withQuestion, setWithQuestion] = useState(Boolean(existing?.question) || initialMode === 'practice');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked.current || (!body.trim() && (!withQuestion || !question.trim())) || (withQuestion && !question.trim())) return;
    locked.current = true; setBusy(true); setError('');
    try {
      const saved = await study.save(projectId, { id, expectedVersion: existing?.version ?? null, source, body, question: withQuestion ? question : '' });
      studyChanged(projectId);
      if (mounted.current) onSaved(saved);
    } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  return <section className="study-surface" aria-label={existing ? 'Edit note' : 'Save a passage'}>
    <div className="study-toolbar"><button className="text-action" disabled={busy} onClick={onClose}>Back</button></div>
    <h2>{existing ? 'Edit note' : withQuestion ? (source ? 'Practice this passage' : 'Write a question') : 'Write a note'}</h2>
    {source && <><div className="study-provenance"><strong>{source.title}</strong><span>{describeLocation(source)}</span></div>
    <blockquote className="study-quotation">{source.quote}</blockquote></>}
    <form onSubmit={event => { void submit(event); }}>
      <label className="study-field">{withQuestion ? 'Your explanation (optional)' : 'Your note'}
        <textarea value={body} onChange={e => setBody(e.target.value)} autoFocus={!withQuestion} rows={4} maxLength={4096} placeholder="In your own words…" />
      </label>
      <label className="study-check"><input type="checkbox" checked={withQuestion} onChange={e => setWithQuestion(e.target.checked)} />Practice this later</label>
      {withQuestion && <label className="study-field">Question to revisit
        <input value={question} required autoFocus={initialMode === 'practice'} onChange={e => setQuestion(e.target.value)} maxLength={512} placeholder="What would you like to explain or predict?" />
      </label>}
      {error && <p role="alert" className="dialog-error">{error}</p>}
      <div className="study-actions"><button type="button" className="button quiet" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={busy || (withQuestion ? !question.trim() : !body.trim())}>{busy ? 'Saving…' : 'Save note'}</button></div>
    </form>
  </section>;
}
