import { useEffect, useState } from 'react';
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
  onFiles: () => void;
  onVisit: (page: LibraryPage) => void;
  revision: number;
}

type Recent = LearningTarget & {page?:number};
function resumeLabel(source: Recent) {
  if (source.kind === 'wiki') return source.locator ? source.locator.replaceAll('_',' ') : 'Wikipedia';
  if (source.page && /\.pdf$/i.test(source.title || '')) return 'Page ' + source.page;
  return source.locator ? locationLabel(source.locator) : 'Project file';
}

export function ProjectChoice({folders, projectId, onProject, onCreate}: {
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

export function LibraryHome({project, folders, query, onQuery, onAsk, onProject, onCreate, onFiles, onVisit, revision}: Props) {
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
  const term = query.trim();
  return <div className="library-page">
    <div className="library-title"><h2>Library</h2><ProjectChoice folders={folders} projectId={projectId} onProject={onProject} onCreate={onCreate} /></div>
    <label className="library-search"><Icon name="search" /><input value={query} type="search" maxLength={250} aria-label="Search library" placeholder={projectId ? 'Search articles, files, and notes' : 'Search offline articles'} onChange={e => onQuery(e.target.value)} /></label>
    <div className="library-ask"><button className="text-action" onClick={() => onAsk(term || undefined)}><Icon name="message" />{term ? 'Ask about “' + term + '”' : 'Ask the library'}</button></div>
    {error && <p role="alert" className="dialog-error">{error}</p>}
    {term ? <LibrarySearch key={JSON.stringify([projectId,term])} query={term} documents={files} projectId={projectId} onRead={read} onFindPack={() => onVisit({screen:'packs', query:term})} onNote={id => onVisit({screen:'notes', noteId:id})} /> :
      <>
        {!!recent.length && <section className="library-section"><h3>Continue reading</h3>
          {recent.slice(0,4).map(source => <ResultRow key={source.kind + source.id} icon={source.kind === 'wiki' ? 'book' : 'file'} title={source.title || 'Untitled source'}
            detail={resumeLabel(source)} onClick={() => read({...source, locator: undefined})} />)}
        </section>}
        <section className="library-section"><div className="library-section-heading"><h3>Sources</h3><button className="text-action" onClick={() => onVisit({screen:'packs'})}>Manage packs</button></div>
          <ResultRow title="Offline Wikipedia" detail="Browse articles on this Mac" icon="book" onClick={() => onVisit({screen:'wiki'})} />
          {project && <ResultRow title="Project files" detail={files.length ? files.length + (files.length === 1 ? ' file' : ' files') : 'Add a paper or link a folder'} icon="folder" onClick={onFiles} />}
          {project && <ResultRow title="Lecture capture" icon="mic" onClick={() => onVisit({screen:'lecture'})} />}
          {files.filter(file => !recent.slice(0,4).some(source => source.kind === 'file' && source.id === file.id)).slice(0,4).map(file => <ResultRow key={file.id} icon="file" title={file.name} detail={file.linkedPath === file.name ? undefined : file.linkedPath || undefined} onClick={() => read({kind:'file',id:file.id,title:file.name})} />)}
        </section>
        {project ? <section className="library-section"><h3>Study</h3>
          <ResultRow title="Knowledge map" icon="map" onClick={() => onVisit({screen:'map'})} />
          <ResultRow title="Notes and connections" icon="edit" onClick={() => onVisit({screen:'notes'})} />
          <ResultRow title="Practice" detail={due ? due + (due === 1 ? ' question ready' : ' questions ready') : 'Revisit your questions'} icon="clock" onClick={() => onVisit({screen:'notes', tab:'review'})} />
        </section> : <div className="library-project-prompt"><p>Choose a project to read your files, connect notes, and practice.</p><button className="text-action" onClick={onCreate}>Create a project</button></div>}
      </>}
  </div>;
}
