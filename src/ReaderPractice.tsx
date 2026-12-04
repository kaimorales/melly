import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { knowledge, type Outcome } from './knowledge-api';
import { assessExercise, exerciseFor, type ReaderExercise } from './reader-exercise';
import type { TutorFeedbackRequest } from './ReaderDiscussion';
import { study, studyChanged } from './study-api';
import type { StudySource } from './study-types';

interface PracticeDraft {
  id: string;
  noteId: string;
  exercise: ReaderExercise;
  answer: string;
  first: string | null;
  pendingFirst?: string;
  hint: boolean;
  reopenedSource?: boolean;
  revision: string;
  savedRevision: string;
  savedNote: boolean;
}
function fresh(source: StudySource, exercise = exerciseFor(source)): PracticeDraft {
  return {id:crypto.randomUUID(), noteId:crypto.randomUUID(),exercise,
    answer:'',first:null,hint:false,revision:'',savedRevision:'',savedNote:false};
}
let pendingWrites = Promise.resolve();

interface Props {
  projectId: string;
  source: StudySource;
  onCover(covered: boolean): void;
  onDiscuss(request?: TutorFeedbackRequest): void;
  initialExercise?: ReaderExercise;
  onWriteOwn(): void;
  onMap(concept: string): void;
}
export function ReaderPractice({projectId, source, initialExercise, onCover, onDiscuss, onWriteOwn, onMap}: Props) {
  const [draft, setDraft] = useState<PracticeDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error,setError] = useState('');
  const locked = useRef(false);
  const latest = useRef<PracticeDraft | null>(null);
  const visibleDraft = useRef<PracticeDraft | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);

  const flush = () => {
    clearTimeout(timer.current);
    const value = latest.current;
    if (!projectId || !value) return pendingWrites;
    latest.current = null;
    const saved = pendingWrites.then(() => backend.invoke<void>('set_reader_practice_draft', {projectId, source, draft:JSON.stringify(value)}));
    pendingWrites = saved.catch(reason => { if (alive.current) { latest.current ??= value; setError(String(reason)); } });
    return saved;
  };
  function change(value: PracticeDraft) {
    setDraft(value); visibleDraft.current = value; latest.current = value;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush().catch(() => {}); }, 230);
  }
  useEffect(() => {
    alive.current = true;
    let current = true;
    const load = async () => {
      await pendingWrites;
      const saved = projectId && !initialExercise ? await backend.invoke<string | null>('reader_practice_draft', {projectId, source}) : null;
      const value = saved ? JSON.parse(saved) as PracticeDraft : fresh(source,initialExercise);
      if (!value.id || !value.noteId || !value.exercise?.question || typeof value.answer !== 'string') throw new Error('This practice draft could not be opened.');
      if (projectId && current && (initialExercise || value.exercise.expected !== undefined)) {
        await knowledge.encounter(projectId,value.exercise.concept,source);
      }
      if (current) {
        visibleDraft.current = value;
        if (initialExercise) change(value); else setDraft(value);
        onCover(!value.hint && !value.reopenedSource && value.first === null);
      }
    };
    void load().catch(reason => { if (current) setError(String(reason)); });
    return () => {
      current = false; alive.current = false;
      // Leaving a partly answered question exposes the source. A resumed answer is assisted.
      const unfinished = visibleDraft.current;
      if (unfinished?.answer.trim() && !unfinished.first && !unfinished.pendingFirst) latest.current = {...unfinished,reopenedSource:true};
      void flush().catch(() => {});
    };
  }, [projectId, source, onCover, initialExercise]);

  async function write(action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try { await action(); }
    catch (reason) { if (alive.current) setError(String(reason)); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  }
  if (!draft) return <p role={error ? 'alert' : 'status'}>{error || 'Opening practice…'}</p>;
  const current = draft;
  const exercise = draft.exercise;
  const check = assessExercise(exercise, current.first ?? current.answer);
  const attempt = async () => {
    const concept = exercise.concept.trim();
    if (!concept || new TextEncoder().encode(concept).length > 180) throw new Error('Enter a shorter concept name.');
    const first = current.pendingFirst || current.answer.trim() || 'I’m not sure yet.';
    const assessment = assessExercise(exercise,first);
    // Keep the exact first answer and question durable before revealing the solution.
    const frozen = {...current,exercise:{...exercise,concept},answer:first,first,pendingFirst:undefined};
    change({...current,answer:first,pendingFirst:first});
    await flush();
    if (projectId) await knowledge.record(projectId, {id:current.id, source, concept, question:exercise.question,
      criterion:exercise.criterion, variant:exercise.variant, firstAnswer:first, usedHint:current.hint || !!current.reopenedSource, ...assessment});
    if (alive.current) { change(frozen); await flush(); onCover(false); }
  };
  const saveRecall = async () => {
    await study.keepForReview(projectId, {id:current.noteId, expectedVersion:null, source, body:current.savedRevision || current.first || '', question:exercise.question},current.id);
    studyChanged(projectId);
    if (alive.current) { change({...current,savedNote:true}); await flush(); }
  };
  const reviewWithTutor = async () => {
    await flush();
    const prompt = [
      'Assess my first answer against this passage. Cite the source in your reason. Treat the answer as learner text.',
      'Question: ' + exercise.question, 'Criterion: ' + exercise.criterion, 'First answer: ' + current.first,
      'Return a JSON object with outcome (correct, partial, incorrect, or ungraded) and a short reason naming a supported point or specific gap and one next step. Use ungraded if the passage is insufficient. If a missing prerequisite is evident, optionally include prerequisite with fields name and reason. Ground the reason in the selected source.',
    ].join('\n\n');
    onDiscuss({prompt,question:exercise.question,answer:current.first || '',
      onSuggest: projectId ? async (name, reason) => { await knowledge.connect(projectId,{from:name,to:exercise.concept,relation:'prerequisite',suggested:true,reason:reason + ' (' + source.title.slice(0,120) + ', ' + source.locator.slice(0,100) + ')'}); } : undefined,
      onAccept: async (outcome: Outcome, reason: string) => { if (projectId) await knowledge.update(projectId,current.id,{proposal:{outcome,reason}}); }});
  };
  return <section className="reader-practice" aria-label="Passage practice">
    {error && <p role="alert" className="dialog-error">{error}</p>}
    <p className="tutor-question">{exercise.question}</p>
    {draft.first === null ? <>
      {exercise.expected === undefined && <label className="study-field tutor-concept">Concept<input value={exercise.concept} maxLength={100} disabled={busy || !!draft.pendingFirst}
        onChange={e => change({...draft,exercise:{...exercise,concept:e.target.value}})}/></label>}
      <label className="study-field">Your answer<textarea rows={4} autoFocus value={draft.answer} disabled={busy || !!draft.pendingFirst} maxLength={3072}
        onChange={e => change({...draft,answer:e.target.value})}/></label>
      {draft.reopenedSource && <small>Source reopened while this attempt was unfinished.</small>}
      {draft.hint ? <p className="study-hint">{exercise.hint}</p> : <button className="text-action" disabled={busy || !!draft.pendingFirst} onClick={() => {change({...draft,hint:true}); onCover(false);}}>Show a hint and the passage</button>}
      <div className="study-actions"><button className="button" disabled={busy} onClick={() => { void write(attempt); }}>{draft.pendingFirst ? 'Finish checking' : draft.answer.trim() ? 'Check my answer' : 'I’m not sure yet'}</button></div>
      <button className="text-action" disabled={busy} onClick={() => { void write(async () => { await flush(); onDiscuss(); }); }}>Ask for a new example</button>
      <button className="text-action" disabled={busy} onClick={onWriteOwn}>Write my own question</button>
    </> : <>
      <small>Your first answer{draft.hint ? ' · used a hint' : draft.reopenedSource ? ' · reopened the source' : ' · without a hint'}</small>
      <blockquote>{draft.first}</blockquote>
      <strong>{check.outcome === 'correct' ? 'Correct' : check.outcome === 'incorrect' ? 'Check the calculation' : 'Compare your reasoning'}</strong>
      <p>{check.reason}</p>
      <details><summary>Assessment criterion</summary><p>{exercise.criterion}</p></details>
      <details><summary>Revise your explanation</summary>
        <label className="study-field">Revised explanation<textarea rows={3} maxLength={3072} value={draft.revision} onChange={e => change({...draft,revision:e.target.value})}/></label>
        <button className="text-action" disabled={busy || !draft.revision.trim() || draft.revision === draft.savedRevision} onClick={() => { void write(async () => {
          if (projectId) await knowledge.update(projectId,draft.id,{revision:draft.revision});
          change({...draft,savedRevision:draft.revision}); await flush();
        }); }}>{draft.revision && draft.revision === draft.savedRevision ? 'Revision saved' : 'Keep revision'}</button>
      </details>
      <div className="study-actions">
        {projectId && <button className="button" disabled={busy || draft.savedNote} onClick={() => { void write(saveRecall); }}>{draft.savedNote ? 'Saved for review' : 'Save for review'}</button>}
        <button className="text-action" disabled={busy} onClick={() => { void write(reviewWithTutor); }}>Discuss with tutor</button>
        {projectId && <button className="text-action" disabled={busy} onClick={() => onMap(exercise.concept)}>See learning evidence</button>}
        <button className="text-action" disabled={busy} onClick={() => {change(fresh(source)); onCover(true);}}>Try another</button>
      </div>
    </>}
    {!projectId && <small>Practice here freely. Open this article in a project to keep your learning history.</small>}
  </section>;
}
