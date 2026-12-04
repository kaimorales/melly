import { useEffect, useState } from 'react';
import { ConceptEvidence } from './ConceptEvidence';
import { ConceptDiagram } from './ConceptDiagram';
import { ConceptRelations } from './ConceptRelations';
import { knowledge, type Concept, type ConceptDetail, type LearningState, type Neighborhood } from './knowledge-api';
import { studyPath, type StudyPath } from './knowledge-path';
import { onStudyChanged } from './study-api';
import { describeLocation, type StudySource } from './study-types';
import './knowledge-map.css';

const states: Record<LearningState, string> = {
  unexplored: 'Unexplored', encountered: 'Encountered', learning: 'Learning', demonstrated: 'Demonstrated', retained: 'Retained',
};
const stateReason: Record<LearningState, string> = {
  unexplored: 'You can explore this concept whenever you like.',
  encountered: 'This concept is in your project. Practice will add evidence here.',
  learning: 'Your attempts show what to work on next.',
  demonstrated: 'You applied this concept independently in practice.',
  retained: 'You applied this concept again after a delay.',
};
function label(concept: Concept) {
  return states[concept.state] + (concept.dueAt !== null && concept.dueAt <= Date.now() ? ' · Review due' : '');
}
interface Props {
  projectId: string; focus?: string; source?: StudySource; noteId?: string;
  onDiscuss: (question: string) => void; onExplore: (query: string) => void;
  onBack: () => void; onFocus: (name: string) => void;
  onRead: (source: StudySource) => void; onNote: (id: string) => void; onReview: () => void;
}
export function KnowledgeMap({ projectId, focus = '', source, noteId, onBack, onFocus, onRead, onNote, onReview, onExplore, onDiscuss }: Props) {
  const [query, setQuery] = useState('');
  const [diagram, setDiagram] = useState(false);
  const [revision, setRevision] = useState(0);
  const [area, setArea] = useState<Neighborhood | null>(null);
  const [detail, setDetail] = useState<ConceptDetail | null>(null);
  const [goal, setGoal] = useState<string | null>(null);
  const [pathOpen, setPathOpen] = useState(false);
  const [path, setPath] = useState<StudyPath | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => onStudyChanged(projectId, () => setRevision(n => n + 1)), [projectId]);
  useEffect(() => {
    let live = true;
    setArea(null); setDetail(null); setError('');
    const load = async () => {
      try {
        const [map, info, target] = await Promise.all([knowledge.map(projectId, focus, query),
          focus ? knowledge.detail(projectId, focus) : null, knowledge.goal(projectId)]);
        if (live) { setArea(map); setDetail(info); setGoal(target); }
      } catch (failure) { if (live) setError(String(failure)); }
    };
    const timer = window.setTimeout(() => { void load(); }, query ? 100 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [projectId, focus, query, revision]);
  useEffect(() => {
    setPath(null);
    if (!goal || !pathOpen) return;
    const controller = new AbortController();
    studyPath(projectId, goal, controller.signal).then(result => { if (!controller.signal.aborted) setPath(result); })
      .catch(failure => { if (!controller.signal.aborted) setError(String(failure)); });
    return () => controller.abort();
  }, [goal, projectId, pathOpen, revision]);
  async function mutate(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); } catch (failure) { setError(String(failure)); }
    finally { setBusy(false); }
  }
  const creating = query.trim();
  const attached = detail && ((!source || detail.sources.some(s => s.id === source.id && s.locator === source.locator && s.quote === source.quote)) &&
    (!noteId || detail.notes.some(note => note.id === noteId)));
  return <section className="study-surface concept-map" aria-label="Knowledge map">
    <button data-library-entry className="text-action" onClick={onBack}>Back</button>
    <h2>{focus || 'Knowledge map'}</h2>
    {area && area.concepts.length > 0 && <div className="study-inline">
      <button className="text-action" onClick={() => onDiscuss(focus ? 'What should I practice next for ' + focus + ', given my learning history?' : 'What should I practice next, given my learning history?')}>Ask about my progress</button>
      {focus && <button className="text-action" onClick={() => onExplore(focus)}>Find reading in Library</button>}
    </div>}
    {error && <p role="alert" className="dialog-error">{error}</p>}
    {!focus && <>
      {(source || noteId) && <p>Choose a concept to link to {noteId ? 'your note' : 'this passage'}.</p>}
      <input className="study-search" type="search" aria-label="Find a concept" maxLength={96} placeholder="Find or add a concept…" value={query} onChange={e => setQuery(e.target.value)} />
      {area && area.concepts.length > 0 && !query && <div className="study-tabs" role="group" aria-label="Map view">
        <button aria-pressed={!diagram} onClick={() => setDiagram(false)}>List</button>
        <button aria-pressed={diagram} onClick={() => setDiagram(true)}>Diagram</button></div>}
      {area && !query && diagram && area.concepts.length > 0 && <ConceptDiagram area={area} describe={label} onFocus={onFocus} />}
      {area && (!diagram || query) && area.concepts.map(concept => <button className="study-list-row" key={concept.name} onClick={() => onFocus(concept.name)}><strong>{concept.name}</strong><small>{label(concept)}</small></button>)}
      {area && creating && !area.concepts.some(c => c.name.toLowerCase() === creating.toLowerCase()) &&
        <button className="text-action" disabled={busy} onClick={() => void mutate(async () => { await knowledge.encounter(projectId, creating, source, noteId); onFocus(creating); })}>Add “{creating}”</button>}
      {area && !creating && !area.concepts.length && <div className="study-block"><p className="study-muted">Practice a passage or add a concept to start your map.</p>
        <button className="text-action" disabled={busy} onClick={() => void mutate(async () => { await knowledge.encounter(projectId, 'Self-attention', source, noteId); onFocus('Self-attention'); })}>Explore self-attention</button></div>}
    </>}
    {focus && detail && <>
      <p className="concept-state"><strong>{label(detail.concept)}</strong> {stateReason[detail.concept.state]}</p>
      <div className="study-inline">
        {(source || noteId) && (attached ? <small>Linked to {noteId ? 'this note' : 'this passage'}</small> :
          <button className="button" disabled={busy} onClick={() => void mutate(() => knowledge.encounter(projectId, focus, source, noteId))}>Link {noteId ? 'this note' : 'this passage'}</button>)}
        {goal !== focus && <button className="text-action" disabled={busy} onClick={() => void mutate(async () => { await knowledge.setGoal(projectId, focus); setPathOpen(true); })}>Set as learning goal</button>}
        {detail.concept.dueAt !== null && detail.concept.dueAt <= Date.now() && <button className="button" onClick={onReview}>Open due questions</button>}
      </div>
      <ConceptRelations key={focus} projectId={projectId} name={focus} edges={area?.edges.filter(edge => [edge.from,edge.to].some(name => name.toLowerCase() === focus.toLowerCase())) ?? []} onFocus={onFocus} />
      <section className="study-block"><h3>Sources and notes</h3>
        {detail.sources.map(s => <button key={JSON.stringify([s.kind,s.id,s.locator,s.quote])} className="study-list-row" onClick={() => onRead(s)}><strong>{s.title}</strong><small>{describeLocation(s)} · {s.quote}</small></button>)}
        {detail.notes.map(n => <button className="study-list-row" key={n.id} onClick={() => onNote(n.id)}><strong>{n.title}</strong><small>Project note</small></button>)}
        {!detail.sources.length && !detail.notes.length && <p className="study-muted">Open Connections on a passage or note to link it here.</p>}
      </section>
      <section className="study-block"><h3>Learning evidence</h3>
        {detail.evidence.map(item => <ConceptEvidence key={item.id} projectId={projectId} item={item} onRead={onRead} />)}
        {!detail.evidence.length && <p className="study-muted">No attempts recorded yet.</p>}
      </section>
    </>}
    {!area && !error && <p role="status">Opening map…</p>}
    {goal && <section className="study-block"><div className="study-heading-row"><h3>Learning goal</h3>
      <button className="text-action" onClick={() => setPathOpen(open => !open)}>{pathOpen ? 'Hide path' : 'Show path'}</button></div>
      <button className="text-action" onClick={() => onFocus(goal)}>{goal}</button>
      {pathOpen && <>{path ? <ol className="concept-path">{path.steps.map(step => <li key={step.name}><button className="text-action" onClick={() => onFocus(step.name)}>{step.name}</button><small>{label(step)}</small></li>)}</ol> : <p role="status">Finding prerequisites…</p>}
        {path?.limited && <small>Showing the first 32 connected concepts.</small>}
        <button className="text-action" disabled={busy} onClick={() => void mutate(() => knowledge.setGoal(projectId, null))}>Clear goal</button></>}
    </section>}
  </section>;
}
