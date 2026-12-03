import { useState } from 'react';
import { Icon } from './icons';
import { Dialog } from './dialogs';
import { hasLearningSources, type LearningScope, type LearningSource } from './learning-source';

interface Props {
  scope: LearningScope;
  projectName?: string;
  providerName?: string;
  disabled: boolean;
  onChange: (scope: LearningScope) => void;
  onLibrary: () => void;
}

export function LearningSourceButton({scope, projectName, providerName, disabled, onChange, onLibrary}: Props) {
  const [open, setOpen] = useState(false);
  const options = [
    { key: 'wiki', name: 'Offline Wikipedia', detail: 'Search the packs downloaded on this Mac.' },
    { key: 'files', name: 'Project files', detail: projectName ? 'Read matching passages in '+projectName+'.' : 'Open a project chat to include its files.' },
    { key: 'notes', name: 'My notes', detail: projectName ? 'Search your explanations and questions in '+projectName+'.' : 'Open a project chat to include its notes.' },
  ] as const;
  return <>
    <button type="button" className="round-control" aria-label="Learning sources" title="Learning sources" aria-pressed={hasLearningSources(scope)} disabled={disabled} onClick={()=>setOpen(true)}><Icon name="book" /></button>
    {open && <Dialog title="Learning sources" onClose={()=>setOpen(false)}>
      <p>Include matching passages with your next question. {providerName ? 'They will be sent to '+providerName+'.' : 'Choose a model before sending.'}</p>
      <div className="learning-scope-options">{options.map(({key,name,detail})=><label key={key}>
        <input type="checkbox" checked={!!scope[key]} disabled={disabled || (!projectName && key!=='wiki')} onChange={e=>onChange({...scope,[key]:e.target.checked})} />
        <span>{name}<small>{detail}</small></span>
      </label>)}</div>
      <div className="dialog-actions"><button className="button quiet" onClick={()=>{setOpen(false);onLibrary();}}>Open library</button><button className="button primary" onClick={()=>setOpen(false)}>Done</button></div>
    </Dialog>}
  </>;
}

export function LearningScopeSummary({scope, provider}: {scope:LearningScope; provider?:string}) {
  const sources = [scope.wiki && 'Wikipedia', scope.files && 'project files', scope.notes && 'notes'].filter(Boolean);
  if (!sources.length && !scope.passage) return null;
  return <div className="folder-consent"><Icon name="book" /><span>{sources.length ? 'Searching ' + sources.join(', ') : 'Selected passage'}{provider ? ' · ' + provider : ''}</span></div>;
}

export function SelectedPassage({source,disabled,onOpen,onRemove}: {source:LearningSource;disabled:boolean;onOpen:()=>void;onRemove:()=>void}) {
  return <div className="learning-passage-chip"><button type="button" className="source" title={source.quote} onClick={onOpen}><Icon name="book" /><span>{source.title}</span><Icon name="right" /></button><button type="button" className="icon-button" disabled={disabled} aria-label="Remove selected passage" onClick={onRemove}><Icon name="close" /></button></div>;
}
