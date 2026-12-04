import { useEffect, useId, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { LibrarySearch, ResultRow } from './LibrarySearch';
import { locationLabel } from './reader-types';
import { onStudyChanged, study } from './study-api';
import type { Folder } from './types';
import type { ProjectFile } from './ProjectFiles';
import type { LearningTarget } from './learning-source';
import type { LibraryPage } from './learning-navigation';

interface Props {
  project: Folder | undefined;
  folders: Folder[];
  query: string;
  onAsk: (question?: string) => void;
  onQuery: (next: string) => void;
  onProject: (id: string | null) => void;
  onCreate: () => void;
  onVisit: (page: LibraryPage) => void;
  revision: number;
}

type Recent = LearningTarget & {page?:number};
function resumeLabel(source: Recent) {
  if (source.kind === 'wiki') return source.locator ? source.locator.replaceAll('_',' ') : 'Wikipedia';
  if (source.page && /\.pdf$/i.test(source.title || '')) return 'Page ' + source.page;
  return source.locator ? locationLabel(source.locator) : 'Project file';
}

function ProjectChoice({folders, projectId, onProject, onCreate}: {
  folders: Folder[]; projectId: string | null; onProject: (id: string | null) => void; onCreate: () => void;
}) {
  return <div className="library-project-choice"><Icon name="folder" />
    <select aria-label="Library project" value={projectId || ''} onChange={e => {
      if (e.target.value === 'new-project') onCreate(); else onProject(e.target.value || null);
    }}>
      <option value="">Personal library</option>
      {folders.map(folder => <option key={folder.id} value={folder.id}>{folder.title}</option>)}
      <option value="new-project">New project…</option>
    </select>
  </div>;
}

function LibraryAction({title, detail, icon, onClick}: {title: string; detail: string; icon: string; onClick: () => void}) {
  const id = useId();
  return <button className="library-action" aria-label={title} aria-describedby={id} onClick={onClick}>
    <Icon name={icon}/><span><strong>{title}</strong><small id={id}>{detail}</small></span><Icon name="chevron" className="library-action-arrow"/>
  </button>;
}

export function LibraryHome({project, folders, query, onQuery, onAsk, onProject, onCreate, onVisit, revision}: Props) {
  const projectId = project?.id ?? null;
  const [files, setFiles] = useState<ProjectFile[]>([]);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [due, setDue] = useState(0);
  const [error, setError] = useState('');
  const [studyRevision, setStudyRevision] = useState(0);
  useEffect(() => {
    if (projectId) return onStudyChanged(projectId, () => setStudyRevision(value => value + 1));
  }, [projectId]);
  useEffect(() => {
    let active = true;
    const failed = (reason: unknown) => { if (active) setError(String(reason)); };
    setError('');
    backend.invoke<Recent[]>('library_recent', {projectId}).then(items => { if (active) setRecent(items); }).catch(failed);
    if (projectId) {
      backend.invoke<ProjectFile[]>('project_files', {folderId: projectId}).then(items => { if (active) setFiles(items); }).catch(failed);
      study.due(projectId).then(items => { if (active) setDue(items.length); }).catch(failed);
    }
    return () => { active = false; };
  }, [projectId, revision, studyRevision]);
  const read = (source: LearningTarget) => onVisit({screen:'reader', source});
  const openFiles = () => onVisit({screen:'files'});
  const term = query.trim();
  const recentSources = recent.slice(0,4);
  const otherFiles = files.filter(file => !recentSources.some(source => source.kind === 'file' && source.id === file.id)).slice(0,4);
  return <div className="library-page">
    <div className="library-title"><h2>Library</h2><ProjectChoice folders={folders} projectId={projectId} onProject={onProject} onCreate={onCreate} /></div>
    <label className="library-search"><Icon name="search" /><input value={query} type="search" maxLength={250} aria-label="Search library" placeholder={projectId ? 'Search articles, files, and notes' : 'Search offline articles'} onChange={e => onQuery(e.target.value)} /></label>
    <div className="library-ask"><button onClick={() => onAsk(term || undefined)}><Icon name="message" /><span>{term ? 'Ask about “' + term + '”' : 'Ask the library'}</span></button>
      {term && <button onClick={() => onVisit({screen:'packs',query:term})}><Icon name="globe"/>Find a Wikipedia pack</button>}
    </div>
    {error && <p role="alert" className="dialog-error">{error}</p>}
    {term ? <LibrarySearch key={JSON.stringify([projectId,term])} query={term} documents={files} projectId={projectId} onRead={read} onFiles={openFiles} onNote={id => onVisit({screen:'notes', noteId:id})} /> :
      <>
        <nav className="library-directory" aria-label="Library activities">
          <section><h3>Read and collect</h3><div className="library-action-list">
            <LibraryAction title="Download Wikipedia packs" detail="Find a subject or choose individual articles" icon="globe" onClick={() => onVisit({screen:'packs'})}/>
            <LibraryAction title="Offline Wikipedia" detail="Read downloaded articles" icon="book" onClick={() => onVisit({screen:'wiki'})}/>
            <LibraryAction title="Papers and files" detail="Open a PDF or link a folder" icon="folder" onClick={openFiles}/>
            <LibraryAction title="Lecture capture" detail="Record or import a transcript" icon="mic" onClick={() => onVisit({screen:'lecture'})}/>
          </div></section>
          <section><h3>Study</h3><div className="library-action-list">
            <LibraryAction title="Notes and connections" detail="Write a note and link its sources" icon="edit" onClick={() => onVisit({screen:'notes'})}/>
            <LibraryAction title="Practice" detail={due ? due + (due === 1 ? ' question ready' : ' questions ready') : 'Review your saved questions'} icon="clock" onClick={() => onVisit({screen:'notes',tab:'review'})}/>
            <LibraryAction title="Knowledge map" detail="Explore concepts and learning goals" icon="map" onClick={() => onVisit({screen:'map'})}/>
          </div></section>
        </nav>
        {!!recentSources.length && <section className="library-section"><h3>Continue reading</h3>
          {recentSources.map(source => <ResultRow key={source.kind + source.id} icon={source.kind === 'wiki' ? 'book' : 'file'} title={source.title || 'Untitled source'}
            detail={resumeLabel(source)} onClick={() => read({...source, locator: undefined})} />)}
        </section>}
        {!!otherFiles.length && <section className="library-section"><h3>Project files</h3>
          {otherFiles.map(file => <ResultRow key={file.id} icon="file" title={file.name} detail={file.linkedPath === file.name ? undefined : file.linkedPath || undefined} onClick={() => read({kind:'file',id:file.id,title:file.name})} />)}
        </section>}
      </>}
  </div>;
}
