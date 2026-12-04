import { useState } from 'react';
import { knowledge, type ConceptEdge, type Relation } from './knowledge-api';

const relations: Record<Relation, [string, string]> = {
  prerequisite: ['Prepares you for', 'Builds on'],
  'part-of': ['Part of', 'Includes'],
  related: ['Related to', 'Related to'],
  'application-of': ['Applies', 'Used in'],
};
export function ConceptRelations({ projectId, name, edges, onFocus }: {
  projectId: string; name: string; edges: ConceptEdge[]; onFocus: (name: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState('');
  const [relation, setRelation] = useState<Relation>('related');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  async function change(edge: ConceptEdge, remove = false) {
    if (pending) return;
    setPending(true); setError('');
    try {
      if (remove) await knowledge.disconnect(projectId, edge);
      else await knowledge.connect(projectId, { ...edge, suggested: false });
      setEditing(false); setTarget(''); setReason('');
    } catch (failure) { setError(String(failure)); }
    finally { setPending(false); }
  }
  return <section className="study-block"><div className="study-heading-row"><h3>Connected concepts</h3>
    <button className="text-action" onClick={() => setEditing(!editing)}>{editing ? 'Cancel' : 'Connect concepts'}</button></div>
    {editing && <form className="concept-form" onSubmit={e => { e.preventDefault(); void change({ from: name, to: target.trim(), relation, reason: reason.trim(), suggested: false }); }}>
      <label>{name}<select aria-label="Relationship" value={relation} onChange={e => setRelation(e.target.value as Relation)}>
        {Object.entries(relations).map(([key, labels]) => <option key={key} value={key}>{labels[0]}</option>)}</select></label>
      <label>Concept<input required maxLength={120} autoComplete="off" value={target} onChange={e => setTarget(e.target.value)} /></label>
      <label>Why they connect<input required maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <button className="button" disabled={pending || !target.trim() || !reason.trim()}>Save connection</button>
    </form>}
    {edges.length > 0 && <ul className="concept-branches">{edges.map(edge => {
      const outgoing = edge.from.toLocaleLowerCase() === name.toLocaleLowerCase();
      const other = outgoing ? edge.to : edge.from;
      return <li key={JSON.stringify([edge.from, edge.to, edge.relation])}>
        <button className="study-map-node" onClick={() => onFocus(other)}>
          <small>{relations[edge.relation][outgoing ? 0 : 1]}{edge.suggested ? ' · Suggested' : ''}</small><strong>{other}</strong></button>
        <details><summary>Why this connection?</summary><p>{edge.reason}</p>
          {edge.suggested && <button className="text-action" disabled={pending} onClick={() => { void change(edge); }}>Accept connection</button>}
          <button className="text-action" disabled={pending} onClick={() => { void change(edge, true); }}>{edge.suggested ? 'Dismiss suggestion' : 'Remove connection'}</button>
        </details></li>;
    })}</ul>}
    {edges.length === 0 && !editing && <p className="study-muted">No connections yet.</p>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
  </section>;
}
