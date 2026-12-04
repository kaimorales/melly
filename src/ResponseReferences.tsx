import { useState } from 'react';
import { CitedFigure } from './CitedFigure';
import { sourceIcon } from './source-icon';
import { Icon } from './icons';
import type { Source } from './types';
function ReferenceFigures({source, onSource}: {source: Source; onSource(source: Source): void}) {
  const [open, setOpen] = useState(false);
  if (source.reading?.kind !== 'wiki' || !source.figures?.length) return null;
  return <details className="reference-figures" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Figures from {source.title}</summary>
    {open && source.figures.map(figure => <CitedFigure key={figure.number} source={source} number={figure.number} onSource={onSource} />)}
  </details>;
}

export function ResponseReferences({ sources, onSource }: { sources: Source[]; onSource: (source: Source) => void }) {
  const unique = [...new Map(sources.map(source => [source.id || `${source.kind}:${source.title}:${source.url}`, source])).values()];
  if (!unique.length) return null;
  return <details className="response-references">
    <summary><Icon name="chevron" /><span>{unique.length} {unique.length === 1 ? 'source' : 'sources'}</span></summary>
    <div className="source-row">{unique.map(source => <button key={source.id || `${source.kind}:${source.title}:${source.url}`} className="source" aria-label={`Open source ${source.title}`} title={source.snippet.slice(0, 300) || source.title} onClick={() => onSource(source)}>
      <Icon name={sourceIcon(source)} /><span>{source.title}</span><Icon name={source.kind === 'web' ? 'external' : 'right'} />
    </button>)}{unique.filter(source => source.reading?.kind === 'wiki' && source.figures?.length).map(source => <ReferenceFigures key={source.id} source={source} onSource={onSource} />)}</div>
  </details>;
}
