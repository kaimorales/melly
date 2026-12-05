import { useCallback, useEffect, useRef, useState } from 'react';
import type { Course } from './course-api';
import {
  canStudyMaterial,
  materialsApi,
  type CourseImportState,
  type CourseMaterial,
  type MaterialStudyTarget,
} from './course-materials-api';
import { CourseReadingRoom } from './CourseReaderDiscussion';
import { CourseDocument } from './CourseDocument';
import { lesson, type CourseProgress, type LessonView } from './course-lesson-api';
import { courseTutor } from './course-tutor-api';
import { CourseMaterials, CourseOutlineEditor } from './CourseMaterials';
import { CoursePath } from './CoursePath';
import { CourseSession } from './CourseSession';
import { useCourseTutor } from './useCourseTutor';
import type { ProviderView } from './types';
import { Icon } from './icons';

export type CourseScreen = 'learn' | 'progress' | 'review' | 'materials';
function materialTopic(source: MaterialStudyTarget) {
  const stem = source.title
    .replace(/\.[^.]+$/, '')
    .replace(/[^\p{L}\p{N}\p{M} .,’'()&+–-]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Concept names are bounded in bytes by the native evidence store.
  const encoder = new TextEncoder();
  let title = '';
  for (const character of stem) {
    if (encoder.encode(title + character).length > 90) break;
    title += character;
  }
  return (title.trim() || 'Course reading') + (source.page ? ' · Page ' + source.page : '');
}

export function CourseRoom({
  course,
  screen,
  go,
  provider,
  model,
  settings,
  revision,
  importState,
  importBusy,
  consumeOpenFile,
  addFiles,
  firstTopic,
  onConsumed,
  details,
}: {
  course: Course;
  screen: CourseScreen;
  go: (s: CourseScreen) => void;
  provider?: ProviderView;
  model: string;
  settings: () => void;
  revision: number;
  importState: CourseImportState | null;
  importBusy: boolean;
  consumeOpenFile: () => void;
  addFiles: () => void;
  firstTopic: string | null;
  onConsumed: () => void;
  details: () => void;
}) {
  const [progress, setProgress] = useState<CourseProgress | null>(null);
  const [concept, setConcept] = useState('');
  const [view, setView] = useState<LessonView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [materialRev, setMaterialRev] = useState(0);
  const [outline, setOutline] = useState(false);
  const [files, setFiles] = useState<CourseMaterial[] | null>(null);
  const [filesError, setFilesError] = useState('');
  const [studySource, setStudySource] = useState<MaterialStudyTarget | null>(null);
  const [showReader, setShowReader] = useState(false);
  const [failedLesson, setFailedLesson] = useState(false);
  const mounted = useRef(true);
  const switchId = useRef(0);
  const lastRequest = useRef<{
    name: string;
    due: boolean;
    generate: boolean;
    source?: MaterialStudyTarget;
  } | null>(null);
  const conceptRef = useRef('');
  const initial = useRef(firstTopic);
  const tutor = useCourseTutor(course.id, provider, model);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    setFilesError('');
    void materialsApi
      .list(course.id)
      .then((items) => {
        if (live) setFiles(items);
      })
      .catch((e) => {
        if (live) setFilesError(String(e));
      });
    return () => {
      live = false;
    };
  }, [course.id, revision, materialRev]);
  const refresh = useCallback(async () => {
    const p = await lesson.progress(course.id);
    if (mounted.current) setProgress(p);
    return p;
  }, [course.id]);
  const accepted = useCallback(
    (v: LessonView) => {
      if (mounted.current) {
        setView(v);
        setConcept(v.concept);
        conceptRef.current = v.concept;
        void refresh().catch((e) => setError(String(e)));
      }
    },
    [refresh],
  );
  const choose = async (name: string, due = false, generate = false, source?: MaterialStudyTarget) => {
    const version = ++switchId.current;
    lastRequest.current = { name, due, generate, source };
    const current = () => mounted.current && version === switchId.current;
    conceptRef.current = name;
    setConcept(name);
    setView(null);
    setStudySource(source ?? null);
    setShowReader(!!source);
    setFailedLesson(false);
    setError('');
    setBusy(true);
    go('learn');
    setOutline(false);
    try {
      const scope = source ? { fileId: source.fileId, page: source.page } : undefined;
      let next = await lesson.view(course.id, name, scope, true);
      if (!current()) return;
      if (next?.stage === 'complete' && due) {
        next = next.needsFreshReview
          ? await tutor.request((params) => courseTutor.review({ ...params, sessionId: next!.id }))
          : await lesson.action(course.id, next.id, next.exerciseId, 'review');
      } else if (!next && generate && provider) {
        next = await tutor.request((params) =>
          courseTutor.generate({
            ...params,
            concept: name,
            fileId: source?.fileId,
            page: source?.page,
          }),
        );
      }
      if (current() && next) {
        setShowReader(!!(source || next.sourceScope));
        accepted(next);
      }
    } catch (e) {
      if (current()) {
        setFailedLesson(true);
        setError(String(e));
      }
    } finally {
      if (current()) setBusy(false);
    }
  };
  const lastImport = useRef(revision);
  useEffect(() => {
    let live = true;
    if (lastImport.current !== revision && !view) conceptRef.current = '';
    lastImport.current = revision;
    setError('');
    refresh()
      .then(async (p) => {
        if (!live) return;
        if (initial.current) {
          const topic = initial.current;
          initial.current = null;
          onConsumed();
          void choose(topic, false, !!provider);
          return;
        }
        if (!conceptRef.current) {
          const name = p.nextConcept || course.title;
          const generation = switchId.current;
          const saved = await lesson.view(course.id, name);
          if (live && generation === switchId.current) {
            conceptRef.current = name;
            setConcept(name);
            setView(saved);
            setStudySource(null);
            setShowReader(!!saved?.sourceScope);
          }
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [refresh, revision, reload, course.title]);
  const changed = () => {
    setMaterialRev((n) => n + 1);
    if (!view) conceptRef.current = '';
    setReload((n) => n + 1);
  };
  const blocked = busy || tutor.pending;
  const readyFiles = files?.filter(canStudyMaterial) ?? [];
  const single = readyFiles.length === 1 ? readyFiles[0] : undefined;
  const selectedSource: MaterialStudyTarget | undefined =
    studySource ?? (single && !view ? { fileId: single.file.id, title: single.file.name } : undefined);
  const activeCitation = view?.sources.find((ref) => ref.kind === 'file');
  const savedScope = view?.sourceScope;
  const savedSource: MaterialStudyTarget | undefined = savedScope && {
    fileId: savedScope.fileId,
    page: savedScope.page ?? undefined,
    title:
      files?.find((m) => m.file.id === savedScope.fileId)?.file.name ??
      view?.sources.find((ref) => ref.id === savedScope.fileId)?.title ??
      concept,
  };
  const readerFile: MaterialStudyTarget | undefined =
    studySource ??
    savedSource ??
    (activeCitation ? { fileId: activeCitation.id, title: activeCitation.title } : selectedSource);
  const sourceAvailable =
    !!readerFile &&
    (!view ||
      view.stage === 'teach' ||
      view.stage === 'complete' ||
      view.assisted ||
      view.firstAnswer !== null);
  const companion = screen === 'learn' && showReader && sourceAvailable;
  const failedImport =
    !!importState &&
    (!!importState.error ||
      (importState.results.length > 0 && importState.results.every((r) => r.status === 'failed')));
  const unusable = (!!files?.length || failedImport) && !readyFiles.length;
  const study = (source: MaterialStudyTarget) => {
    void choose(materialTopic(source), false, true, source);
  };
  const start = () => {
    const request = failedLesson && lastRequest.current;
    if (unusable || importBusy) {
      go('materials');
      return;
    }
    if (request) void choose(request.name, request.due, request.generate, request.source);
    else {
      // An outlined concept has its own saved lesson even if every concept comes from one PDF.
      const source = studySource ?? (!progress?.concepts.length ? selectedSource : undefined);
      void choose(concept || course.title, false, true, source);
    }
  };
  return (
    <CourseReadingRoom
      request={tutor.request}
      configured={!!provider && !!model}
      pending={tutor.pending}
      settings={settings}
    >
      <header className="course-bar" data-tauri-drag-region>
        <span>{course.title}</span>
        <div className="course-bar-tools">
          <button
            className="button"
            aria-pressed={screen === 'materials'}
            onClick={() => go(screen === 'materials' ? 'learn' : 'materials')}
          >
            <Icon name="folder" />
            Materials
          </button>
          <button className="icon-button" aria-label="Course details" onClick={details}>
            <Icon name="tune" />
          </button>
        </div>
      </header>
      <div className={'course-scroll' + (companion ? ' course-with-reader' : '')}>
        {companion && readerFile && (
          <aside className="course-companion" aria-label="Lesson source">
            <CourseDocument
              key={readerFile.fileId + ':' + (readerFile.page ?? activeCitation?.locator ?? '')}
              mode="companion"
              discuss={readyFiles.some((m) => m.file.id === readerFile.fileId)}
              projectId={course.id}
              fileId={readerFile.fileId}
              title={readerFile.title}
              initialPage={readerFile.page}
              source={activeCitation?.id === readerFile.fileId ? activeCitation : undefined}
              close={() => setShowReader(false)}
            />
          </aside>
        )}
        <main
          className="course-page"
          aria-label={
            screen === 'learn'
              ? 'Learn'
              : screen === 'progress'
                ? 'Course progress'
                : screen === 'review'
                  ? 'Course review'
                  : 'Course materials'
          }
        >
          <div className="course-materials-view" hidden={screen !== 'materials'}>
            <CourseMaterials
              projectId={course.id}
              onChange={changed}
              importState={importState}
              openFileId={screen === 'materials' ? importState?.openFileId : undefined}
              consumeOpenFile={consumeOpenFile}
              importBusy={importBusy || blocked}
              addFiles={addFiles}
              files={files}
              study={study}
            />
          </div>
          {screen === 'materials' ? null : screen === 'progress' || screen === 'review' ? (
            progress && (
              <CoursePath
                key={screen}
                onProgressChange={setProgress}
                courseId={course.id}
                progress={progress}
                review={screen === 'review'}
                onStudy={(name, due) => void choose(name, due, true)}
                onLearn={() => go('learn')}
              />
            )
          ) : (
            <>
              <div className="course-lesson-tools">
                {sourceAvailable && !showReader && (
                  <button className="button" onClick={() => setShowReader(true)}>
                    <Icon name="book" />
                    Show source
                  </button>
                )}
                <button className="button" aria-expanded={outline} onClick={() => setOutline((v) => !v)}>
                  <Icon name="list" />
                  Lesson outline
                </button>
              </div>
              {outline && (
                <div className="course-outline">
                  <CourseOutlineEditor
                    key={revision + ':' + materialRev}
                    projectId={course.id}
                    onChange={changed}
                    onStudy={(name) => void choose(name, false, true)}
                    onSuggest={
                      provider ? () => tutor.request((params) => courseTutor.outline(params)) : undefined
                    }
                  />
                </div>
              )}
              {view ? (
                <CourseSession
                  key={view.id}
                  projectId={course.id}
                  view={view}
                  tutor={tutor.request}
                  modelBusy={tutor.pending}
                  update={accepted}
                  review={() => void choose(view.concept, true)}
                  finish={() => go('progress')}
                />
              ) : (
                <section className="course-start">
                  <div className="course-section-label">{busy ? 'Preparing lesson…' : 'Next lesson'}</div>
                  <h1>{concept || course.title}</h1>
                  <p>
                    {unusable
                      ? 'Add a readable course source to start a lesson.'
                      : selectedSource
                        ? selectedSource.title + (selectedSource.page ? ' · Page ' + selectedSource.page : '')
                        : course.goal && course.goal !== concept
                          ? course.goal
                          : 'Start with a short question to see which parts you already understand.'}
                  </p>
                  {provider ? (
                    <button
                      className="button primary"
                      disabled={blocked || importBusy || !progress || !files || unusable}
                      onClick={start}
                    >
                      {blocked ? 'Preparing lesson…' : failedLesson ? 'Retry lesson' : 'Start lesson'}
                      <Icon name="right" />
                    </button>
                  ) : (
                    <button className="button primary" onClick={settings}>
                      Choose a tutor
                    </button>
                  )}
                  <button className="button" onClick={() => go('materials')}>
                    {failedImport
                      ? 'Review import and retry'
                      : files?.length
                        ? 'View materials'
                        : 'Add course materials'}
                  </button>
                </section>
              )}
            </>
          )}
          {tutor.pending && (
            <div className="course-pending" role="status">
              Waiting for {provider?.name}{' '}
              <button className="button" onClick={tutor.cancel}>
                Cancel request
              </button>
            </div>
          )}
          {filesError && (
            <p className="course-error" role="alert">
              {filesError}{' '}
              <button className="button" onClick={() => setMaterialRev((n) => n + 1)}>
                Reload materials
              </button>
            </p>
          )}
          {error && (
            <p className="course-error" role="alert">
              {error}{' '}
              {!failedLesson && (
                <button
                  className="button"
                  onClick={() => {
                    setError('');
                    setReload((n) => n + 1);
                  }}
                >
                  Reload course
                </button>
              )}
            </p>
          )}
        </main>
      </div>
      {tutor.dialog}
    </CourseReadingRoom>
  );
}
