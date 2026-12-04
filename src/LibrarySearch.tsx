import { useEffect, useState } from 'react';
import { backend } from './backend';
import type { LearningSource, LearningTarget } from './learning-source';
import { locationLabel, wikiTarget } from './reader-types';
import { study } from './study-api';
import type { NoteSummary } from './study-types';
import type { WikiHit } from './wiki-types';
import type { ProjectFile } from './ProjectFiles';
import { Icon } from './icons';
import { OpenPaperButton } from './OpenPaperButton';

type Results = { wiki?: WikiHit[]; files?: LearningSource[]; notes?: NoteSummary[] };
type Group = keyof Results;
interface Props {
  projectId: string | null;
  query: string;
  documents: ProjectFile[];
  onFindPack: () => void;
  onFiles: () => void;
  onRead: (target: LearningTarget) => void;
  onNote: (id: string) => void;
}

export function LibrarySearch({projectId, query, documents, onRead, onNote, onFindPack, onFiles}: Props) {
  const [rows, setRows] = useState<Results>({});
  const [errors, setErrors] = useState<Partial<Record<Group, string>>>({});
  useEffect(() => {
    let active = true;
    setRows({}); setErrors({});
    const timer = window.setTimeout(() => {
      const load = <K extends Group>(group: K, request: Promise<Results[K]>) => {
        request.then(items => {
          if (active) setRows(previous => ({...previous, [group]: items}));
        }).catch(reason => {
          if (active) setErrors(previous => ({...previous, [group]: String(reason)}));
        });
      };
      load('wiki', backend.invoke<WikiHit[]>('wiki_search', {query, limit: 8}));
      if (projectId) {
        load('files', backend.invoke<LearningSource[]>('library_find_files', {projectId, query}));
        load('notes', study.notes(projectId, query).then(page => page.items.slice(0, 8)));
      }
    }, 70);
    return () => { active = false; window.clearTimeout(timer); };
  }, [projectId, query]);

  const groups: Group[] = projectId ? ['wiki', 'files', 'notes'] : ['wiki'];
  const pending = groups.some(group => !rows[group] && !errors[group]);
  const name = query.toLocaleLowerCase();
  const matchingNames = documents.filter(file => (file.linkedPath || file.name).toLocaleLowerCase().includes(name)).slice(0,8);
  const count = matchingNames.length + groups.reduce((total, group) => total + (rows[group]?.length || 0), 0);
  return <section className="library-results" aria-label="Library search results" aria-busy={pending}>
    {!!rows.wiki?.length && <><h3>Offline Wikipedia</h3>{rows.wiki.map(hit =>
      <ResultRow key={JSON.stringify([hit.packId,hit.path])} title={hit.title} detail={hit.snippet} icon="book"
        onClick={() => onRead(wikiTarget(hit.packId, hit.path, hit.title))} />)}</>}
    {!!matchingNames.length && <><h3>Files</h3>{matchingNames.map(file => <ResultRow key={file.id} icon="file" title={file.name} detail={file.linkedPath || undefined}
      onClick={() => onRead({kind:'file',id:file.id,title:file.name})} />)}</>}
    {!!rows.files?.length && <><h3>Project passages</h3>{rows.files.map(hit =>
      <ResultRow key={hit.id + '/' + hit.locator} title={hit.title + ' · ' + locationLabel(hit.locator)} detail={hit.quote} icon="folder" onClick={() => onRead(hit)} />)}</>}
    {!!rows.notes?.length && <><h3>Notes</h3>{rows.notes.map(note =>
      <ResultRow key={note.id} title={note.body || note.question} detail={note.title} icon="edit" onClick={() => onNote(note.id)} />)}</>}
    {groups.map(group => errors[group] && <p key={group} role="alert" className="dialog-error">{errors[group]}</p>)}
    {!count && <p className="library-empty" role="status">{pending ? 'Searching on this Mac…' : Object.keys(errors).length ? 'Some sources could not be searched.' : 'No matching passages. Try a title or a word from the text.'}</p>}
    {!pending && !count && <div className="wiki-packs-actions">
      <button className="button" onClick={onFindPack}>Find a Wikipedia pack</button>
      {projectId ? <OpenPaperButton projectId={projectId} onOpen={file => onRead({kind:'file',id:file.id,title:file.name})}/>
        : <button className="text-action" onClick={onFiles}>Papers and files</button>}
    </div>}
  </section>;
}

export function ResultRow({title, detail, icon, onClick}: {title: string; detail?: string; icon: string; onClick: () => void}) {
  return <button className="library-row" onClick={onClick}>
    <Icon name={icon} /><span><strong>{title}</strong>{detail && <small>{detail}</small>}</span><Icon name="chevron" />
  </button>;
}
