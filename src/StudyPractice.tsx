import { useEffect, useRef, useState } from 'react';
import { study, studyChanged } from './study-api';
import { describeLocation, scheduleLabel, type AttemptDraft, type Rating, type StudyNote, type StudySource } from './study-types';

interface PracticeProps {
  projectId: string;
  noteId: string;
  onBack: () => void;
  onNext: () => void;
  onAsk?: (source: StudySource, question: string) => void;
}

export function StudyPractice({ projectId, noteId, onBack, onNext, onAsk }: PracticeProps) {
  const [note, setNote] = useState<StudyNote | null>(null);
  const [answer, setAnswer] = useState('');
  const [hint, setHint] = useState(false);
  const [changed, setChanged] = useState(false);
  const [compare, setCompare] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [attemptId] = useState(() => crypto.randomUUID());
  const locked = useRef(false);
  const mounted = useRef(true);
  const pendingDraft = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    let alive = true; mounted.current = true;
    Promise.all([study.note(projectId, noteId), study.draft(projectId, noteId)]).then(([saved, draft]) => {
      if (!alive) return;
      setAnswer(draft?.answer ?? ''); setHint(draft?.usedHint ?? false); setNote(saved);
    }).catch(reason => { if (alive) setError(String(reason)); });
    return () => { alive = false; mounted.current = false; };
  }, [projectId, noteId]);

  const saveDraft = (version: number, draft: AttemptDraft) => {
    const pending = pendingDraft.current.catch(() => {}).then(() => study.saveDraft(projectId, noteId, version, draft));
    pendingDraft.current = pending;
    return pending;
  };
  useEffect(() => {
    if (!note || completed || busy || !changed) return;
    const timeout = window.setTimeout(() => {
      void saveDraft(note.version, { answer, usedHint: hint }).catch(reason => { if (mounted.current) setError(String(reason)); });
    }, 450);
    return () => window.clearTimeout(timeout);
  }, [answer, hint, note, completed, busy, changed, projectId, noteId]);

  const finishLater = async () => {
    if (locked.current) return;
    if (!note || completed || !changed) { onBack(); return; }
    locked.current = true; setBusy(true); setError('');
    try {
      await saveDraft(note.version, { answer, usedHint: hint });
      if (mounted.current) onBack();
    } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  const reference = note?.source ?? note?.links[0] ?? null;
  const clueText = reference?.quote ?? note?.body ?? '';
  const clueWords = clueText.trim().split(/\s+/);
  const clue = clueWords.length > 12 ? clueWords.slice(0, 8).join(' ') + '…' : reference ? describeLocation(reference) : '';
  const discuss = async () => {
    if (!note || !reference || !onAsk || locked.current || !answer.trim()) return;
    locked.current = true; setBusy(true); setError('');
    try {
      await saveDraft(note.version, { answer, usedHint: hint });
      const prompt = [
        'Help me check my reasoning against the selected passage.',
        'Practice question: ' + note.question,
        'My answer: ' + answer.trim(),
        'Which parts are supported by the passage? Cite the relevant text, then ask one follow-up I can try.',
      ].join('\n\n');
      if (mounted.current) onAsk(reference, prompt);
    } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  const rate = async (rating: Rating) => {
    if (!note || locked.current || !answer.trim()) return;
    locked.current = true; setBusy(true); setError('');
    try {
      await pendingDraft.current.catch(() => {});
      const updated = await study.grade(projectId, noteId, { id: attemptId, expectedVersion: note.version, answer, rating, usedHint: hint });
      if (mounted.current) { setCompleted(true); setNote(updated); }
      studyChanged(projectId);
    } catch (reason) { if (mounted.current) setError(String(reason)); }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  return <section className="study-surface" aria-label="Recall practice">
    <div className="study-toolbar"><button className="text-action" disabled={busy} onClick={() => { void finishLater(); }}>{completed ? 'Back to notes' : 'Finish later'}</button></div>
    <h2>{completed ? 'Practice saved' : 'Try it yourself'}</h2>
    {error && <p role="alert" className="dialog-error">{error}</p>}
    {!note && !error && <p role="status">Opening question…</p>}
    {note && (completed ? <>
      <p className="study-prompt">{note.question}</p><blockquote className="study-quotation">{answer}</blockquote>
      <p className="study-muted">Next review · {note.dueAt ? scheduleLabel(note.dueAt) : 'Unscheduled'}</p>
      <div className="study-actions"><button className="button" onClick={onNext}>View due questions</button></div>
    </> : <>
      <p className="study-prompt">{note.question}</p>
      <label className="study-field">Your answer<textarea rows={5} value={answer} autoFocus maxLength={4096} readOnly={compare} onChange={e => { setAnswer(e.target.value); setChanged(true); }} placeholder="Explain it, make a prediction, or write what’s unclear…" /></label>
      {compare ? <>
        {reference && <><h3>{note.source ? 'Compare with the passage' : 'Compare with a connected passage'}</h3>
          <div className="study-provenance"><strong>{reference.title}</strong><span>{describeLocation(reference)}</span></div>
          <blockquote className="study-quotation">{reference.quote}</blockquote></>}
        {!reference && !note.body && <p className="study-muted">Which part could you explain confidently? Which part would you like to revisit?</p>}
        {note.body && <><h3>Your saved explanation</h3><p className="study-text">{note.body}</p></>}
        <h3>How did recall feel?</h3>
        <div className="study-ratings" aria-label="Rate this attempt">
          {(['again', 'hard', 'good', 'easy'] as const).map(rating => <button className="button" disabled={busy} key={rating} onClick={() => { void rate(rating); }}>{rating[0].toUpperCase() + rating.slice(1)}</button>)}
        </div>
        <button className="text-action" disabled={busy} onClick={() => setCompare(false)}>Revise answer</button>
        {onAsk && reference && <div className="study-hint"><button className="text-action" disabled={busy} onClick={() => { void discuss(); }}>Discuss my reasoning</button>
          <span>Opens a chat draft with your answer and the passage for you to review.</span></div>}
      </> : <>
        {clue && (hint ? <div className="study-hint"><strong>{reference ? 'Source clue · ' + reference.title : 'From your explanation'}</strong><span>{clue}</span></div> :
          <button className="text-action" onClick={() => { setHint(true); setChanged(true); }}>Give me a hint</button>)}
        <div className="study-actions"><button className="button" onClick={() => { if (!answer.trim()) { setAnswer('I’m not sure yet.'); setChanged(true); } setCompare(true); }}>{answer.trim() ? (reference ? 'Compare with source' : note.body ? 'Compare with my explanation' : 'Reflect on my answer') : 'I’m not sure yet'}</button></div>
      </>}
    </>)}
  </section>;
}
