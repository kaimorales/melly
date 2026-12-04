import { useLayoutEffect, useRef } from 'react';
import { LibraryHome } from './LibraryHome';
import { LibraryProjectPicker } from './LibraryProjectPicker';
import { ProjectFiles } from './ProjectFiles';
import { Icon } from './icons';
import { SourceReader } from './SourceReader';
import { StudyPanel, StudyCapture, StudyBacklinks } from './StudyPanel';
import { WikiPacks, WikiBrowser } from './WikiPacks';
import { wikiTarget } from './reader-types';
import type { LibraryLocation, LibraryPage } from './learning-navigation';
import type { LearningScope, LearningSource, LearningTarget } from './learning-source';
import type { TutorRoute } from './ReaderDiscussion';
import type { Chat, Folder } from './types';
import type { WikiHit } from './wiki-types';
import { KnowledgeMap } from './KnowledgeMap';
import { LectureCapture } from './LectureCapture';
import './learning.css';

interface Props {
  current: LibraryLocation;
  folders: Folder[];
  revision: number;
  onVisit: (page: LibraryPage) => void;
  onReplace: (page: LibraryPage) => void;
  onBack: () => void;
  onProject: (id: string | null) => void;
  onCreate: () => void;
  onCreateProject: (name: string) => Promise<void>;
  tutorRoute: TutorRoute | null;
  onTutorSettings():void;
  onTutorChat(chat:Chat,source:LearningSource):void;
  onChat: (scope: LearningScope, question?: string) => void;
}

export default function LearningWorkspace(props: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const previousProject = useRef(props.current.projectId);
  const {projectId, page} = props.current;
  const location = page.screen === 'reader' ? [page.chooseProject, page.source.id, page.source.locator].join('/')
    : page.screen === 'notes' ? page.noteId || page.tab : undefined;
  useLayoutEffect(() => {
    const region = viewport.current;
    const switchedProject = previousProject.current !== projectId;
    previousProject.current = projectId;
    // Capture and practice move focus into their authoring fields themselves.
    if (!region || region.contains(document.activeElement)) return;
    const selector = page.screen === 'home' && switchedProject ? 'select'
      : page.screen === 'home' ? 'input[type="search"]' : '[data-library-entry]';
    (region.querySelector<HTMLElement>(selector) || region).focus({preventScroll:true});
  }, [projectId, page.screen, location]);

  const label = page.screen === 'reader' ? page.source.title || 'Source reader' : 'Learning library';
  return <div ref={viewport} className="learning-workspace" role="region" aria-label={label} tabIndex={-1}>
    <WorkspacePage {...props} />
  </div>;
}

function WorkspacePage({current, folders, revision, onVisit, onReplace, onBack, onProject, onCreate, onCreateProject, onChat, tutorRoute, onTutorSettings, onTutorChat}: Props) {
  const {projectId, page} = current;
  const project = folders.find(folder => folder.id === projectId);
  const read = (source: LearningTarget) => onVisit({screen:'reader',source});
  const leavePassage = (source: LearningSource, destination: LibraryPage) => {
    onReplace({screen:'reader', source});
    onVisit(destination);
  };
  const onAsk = (source: LearningSource, question?: string) => onChat({passage:source}, question);
  const article = (hit: WikiHit) => read(wikiTarget(hit.packId, hit.path, hit.title));
  const back = <button data-library-entry className="library-back text-action" onClick={onBack}><Icon name="chevron" />Back</button>;
  if (page.screen === 'reader' && (!page.chooseProject || project)) return <SourceReader newExample={page.newExample} projectId={projectId || ''} source={page.source} onBack={onBack} onNavigate={read} onAsk={onAsk}
    onStudyInProject={projectId || page.source.kind !== 'wiki' ? undefined : source => {
      onReplace({screen:'reader',source});
      onVisit({screen:'reader',source,chooseProject:true});
    }}
    tutor={{route:tutorRoute, onSettings:onTutorSettings, onFull:onTutorChat, onMap:(focus,source) => leavePassage(source,{screen:'map',focus,source})}}
    onOpenNote={(noteId, source) => leavePassage(source, {screen:'notes', noteId})}
    onNote={source => leavePassage(source, {screen:'capture', mode:'note', source})}
    onPractice={source => leavePassage(source, {screen:'capture', mode:'practice', source})}
    onConnections={source => leavePassage(source, {screen:'connections', source})} />;
  if (page.screen === 'home') return <div className="library-scroll"><LibraryHome key={projectId || ''} project={project} folders={folders} query={page.query || ''}
    onAsk={question => onChat({wiki:true,files:!!project,notes:!!project,passage:null}, question)} onQuery={query => onReplace({...page,query})} onVisit={onVisit} onProject={onProject} onCreate={onCreate} revision={revision}/></div>;
  if (page.screen === 'packs' || page.screen === 'wiki') return <div className="library-scroll"><div className="library-page">
    {back}{page.screen === 'packs' ? <WikiPacks location={page} onChange={next => onReplace({screen:'packs', ...next})} onBrowse={(packId, edition) => {
      onReplace({...page, resumeId:packId, resumeEdition:edition});
      onVisit({screen:'wiki',packId});
    }} /> : <WikiBrowser initialPackId={page.packId} initialQuery={page.query} onChange={(packId,query) => onReplace({screen:'wiki',packId,query})} onOpen={article} onManage={() => onVisit({screen:'packs'})} />}
  </div></div>;
  if (!project) return <LibraryProjectPicker page={page} folders={folders} onBack={onBack} onProject={onProject} onCreate={onCreateProject} onNew={onCreate}/>;
  return <div className="library-scroll"><div className="library-study">
    {page.screen === 'files' && <ProjectFiles key={project.id} inLibrary project={project} onClose={onBack} onRead={file => read({kind:'file',id:file.id,title:file.name})}/>}
    {page.screen === 'map' && <KnowledgeMap key={project.id + '/' + (page.focus || '')} projectId={project.id} focus={page.focus} source={page.source} noteId={page.noteId}
      onDiscuss={question => onChat({progress:true},question)} onExplore={query => onVisit({screen:'home',query})}
      onBack={onBack} onRead={read} onFocus={focus => { if (focus !== page.focus) onVisit({...page, focus}); }} onNote={noteId => onVisit({screen:'notes',noteId})} onReview={() => onVisit({screen:'notes',tab:'review'})} />}
    {page.screen === 'lecture' && <LectureCapture projectId={project.id} onBack={onBack} onRead={read} />}
    {page.screen === 'notes' && <StudyPanel onNewExample={source=>onVisit({screen:'reader',source,newExample:true})} onMap={note => onVisit({screen:'map',noteId:note.id,source:note.source || undefined})} onOpenNote={noteId => onVisit({screen:'notes', noteId})} onAsk={onAsk} projectId={project.id} initialNoteId={page.noteId} initialView={page.tab} onClose={onBack} onOpenSource={read} />}
    {page.screen === 'capture' && <StudyCapture projectId={project.id} source={page.source} initialMode={page.mode} onClose={onBack} onSaved={note => onReplace({screen:'notes',noteId:note.id})} />}
    {page.screen === 'connections' && <section className="study-surface">{back}<h2>Connections</h2><p>{page.source.title}</p><blockquote className="study-quotation">{page.source.quote}</blockquote>
      <button className="text-action" onClick={() => onVisit({screen:'map',source:page.source})}>Link to a concept</button>
      <StudyBacklinks projectId={project.id} source={page.source} onOpenNote={noteId => onVisit({screen:'notes', noteId})} />
      <button className="text-action" onClick={() => onVisit({screen:'capture', mode:'note', source: page.source})}>Write a note</button>
    </section>}
  </div></div>;
}
