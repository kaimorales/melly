import { useId, useState } from 'react';
import { Icon } from './icons';
import { describeLocation, type StudyNote, type StudySource } from './study-types';

export function StudyConnections({ note, busy, onOpen, onRemove }: {
  note: StudyNote; busy: boolean; onOpen: (source: StudySource) => void; onRemove: (source: StudySource) => void;
}) {
  const [selected, setSelected] = useState<StudySource | null>(note.source);
  const [expanded, setExpanded] = useState(false);
  const descriptionId = useId();
  const sources = note.source ? [note.source, ...note.links] : note.links;
  const identity = (source: StudySource) => JSON.stringify([source.kind,source.id,source.locator,source.quote]);
  const active = sources.find(s => selected && identity(s) === identity(selected)) ?? sources[0];
  const origin = Boolean(note.source && active === note.source);
  const visible = expanded ? sources : sources.slice(0,5);
  if (!active) return <section className="study-block"><h3>Connections</h3><p className="study-muted">No passages linked yet. Choose a related passage below to connect it.</p></section>;
  return <section className="study-map" aria-label="Passage connections">
    <h3>Connections</h3>
    <div className="study-map-graph">
      <div className="study-map-center"><Icon name="edit" /><span>This note</span></div>
      <div className="study-map-neighbors" role="group" aria-label="Connected passages">
        {visible.map((source) => <div className="study-map-branch" key={identity(source)}>
          <button className="study-map-node" aria-pressed={identity(active) === identity(source)} aria-controls={descriptionId} onClick={() => setSelected(source)}>
            <small>{source === note.source ? 'Written on' : 'Linked by you'}</small>
            <strong>{source.title}</strong><span>{describeLocation(source)}</span>
          </button>
        </div>)}
      </div>
    </div>
    {sources.length > 5 && <button className="text-action" onClick={() => setExpanded(e => !e)}>{expanded ? 'Show fewer connections' : 'Show all ' + sources.length + ' passages'}</button>}
    <div className="study-map-selected" id={descriptionId}>
      <blockquote className="study-quotation">{active.quote}</blockquote>
      <div className="study-inline"><button className="button" onClick={() => onOpen(active)}>Open passage</button>
        {!origin && <button className="text-action" disabled={busy} onClick={() => onRemove(active)}>Remove connection</button>}
      </div>
    </div>
  </section>;
}
