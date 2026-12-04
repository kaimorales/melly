import { useState } from 'react';
import { knowledge, type Evidence, type Outcome } from './knowledge-api';
import { describeLocation, type StudySource } from './study-types';

const verdicts: Record<Outcome, string> = {
  correct: 'Correct', partial: 'Partial', incorrect: 'Incorrect', ungraded: 'Unassessed',
};

export function ConceptEvidence({ projectId, item, onRead }: {
  projectId: string; item: Evidence; onRead: (source: StudySource) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [outcome, setOutcome] = useState(item.correction?.outcome ?? item.proposal?.outcome ?? item.outcome);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (!reason.trim() || busy) return;
    setBusy(true); setError('');
    try { await knowledge.update(projectId, item.id, { outcome, reason: reason.trim() }); setEditing(false); }
    catch (failure) { setError(String(failure)); }
    finally { setBusy(false); }
  }
  return <details className="concept-attempt">
    <summary><strong>{item.question}</strong><small>{verdicts[item.correction?.outcome ?? item.proposal?.outcome ?? item.outcome]} · {item.usedHint ? 'With help' : 'Unaided'} · {new Date(item.at).toLocaleDateString()}</small></summary>
    <dl><dt>First answer</dt><dd>{item.firstAnswer}</dd>
      {item.revision && <><dt>Revised answer</dt><dd>{item.revision}</dd></>}
      <dt>Criterion</dt><dd>{item.criterion}</dd>
      <dt>{item.basis === 'worked' ? 'Worked result' : item.basis === 'tutor' ? 'Tutor assessment' : 'Self-assessment'}</dt>
      <dd>{verdicts[item.outcome]}{item.reason && ' · ' + item.reason}</dd>
      {item.proposal && <><dt>Tutor assessment</dt><dd>{verdicts[item.proposal.outcome]} · {item.proposal.reason}</dd></>}
      {item.correction && <><dt>Your correction</dt><dd>{verdicts[item.correction.outcome]} · {item.correction.reason}</dd></>}
    </dl>
    {item.basis === 'self' && !item.proposal && item.correction?.outcome === 'correct' &&
      <p className="study-muted">You marked this answer correct. A worked example or tutor assessment can add evidence for a demonstration.</p>}
    {item.source && <button className="text-action" onClick={() => { if(item.source) onRead(item.source); }}>{item.source.title} · {describeLocation(item.source)}</button>}
    {editing ? <form className="concept-form" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label>Assessment<select value={outcome} onChange={e => setOutcome(e.target.value as Outcome)}>
        {Object.entries(verdicts).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>Your reason<input required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <div className="study-inline"><button className="button" disabled={busy || !reason.trim()}>Save correction</button>
        <button type="button" className="text-action" onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : <button className="text-action" onClick={() => { setReason(item.correction?.reason ?? ''); setEditing(true); }}>Correct assessment</button>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </details>;
}
