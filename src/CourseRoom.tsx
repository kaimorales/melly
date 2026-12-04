import { useCallback, useEffect, useRef, useState } from 'react';
import type { Course } from './course-api';
import type { CourseImportState } from './course-materials-api';
import { lesson, type CourseProgress, type LessonView } from './course-lesson-api';
import { courseTutor } from './course-tutor-api';
import { CourseMaterials, CourseOutlineEditor } from './CourseMaterials';
import { CoursePath } from './CoursePath';
import { CourseSession } from './CourseSession';
import { useCourseTutor } from './useCourseTutor';
import type { ProviderView } from './types';
import { Icon } from './icons';

export type CourseScreen = 'learn' | 'progress' | 'review' | 'materials';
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
  const mounted = useRef(true);
  const switchId = useRef(0);
  const conceptRef = useRef('');
  const initial = useRef(firstTopic);
  const tutor = useCourseTutor(course.id, provider, model);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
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
  const choose = async (name: string, due = false, generate = false) => {
    const version = ++switchId.current;
    const current = () => mounted.current && version === switchId.current;
    conceptRef.current = name;
    setConcept(name);
    setView(null);
    setError('');
    setBusy(true);
    go('learn');
    setOutline(false);
    try {
      let next = await lesson.view(course.id, name);
      if (!current()) return;
      if (next?.stage === 'complete' && due) {
        next = next.needsFreshReview
          ? await tutor.request((params) => courseTutor.review({ ...params, sessionId: next!.id }))
          : await lesson.action(course.id, next.id, next.exerciseId, 'review');
      } else if (!next && generate) {
        next = await tutor.request((params) => courseTutor.generate({ ...params, concept: name }));
      }
      if (current() && next) accepted(next);
    } catch (e) {
      if (current()) setError(String(e));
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
  return (
    <>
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
      <div className="course-scroll">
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
          {screen === 'materials' ? (
            <>
              <h1>Course materials</h1>
              <CourseMaterials
                key={revision}
                projectId={course.id}
                onChange={changed}
                importState={importState}
                importBusy={importBusy}
                addFiles={addFiles}
              />
            </>
          ) : screen === 'progress' || screen === 'review' ? (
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
                  <div className="course-section-label">Next lesson</div>
                  <h1>{concept || course.title}</h1>
                  <p>
                    {course.goal && course.goal !== concept
                      ? course.goal
                      : 'Start with a short question to see which parts you already understand.'}
                  </p>
                  {provider ? (
                    <button
                      className="button primary"
                      disabled={blocked || !progress}
                      onClick={() => void choose(concept || course.title, false, true)}
                    >
                      {blocked ? 'Preparing lesson…' : 'Start lesson'}
                      <Icon name="right" />
                    </button>
                  ) : (
                    <button className="button primary" onClick={settings}>
                      Choose a tutor
                    </button>
                  )}
                  <button className="button" onClick={() => go('materials')}>
                    Add course materials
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
          {error && (
            <p className="course-error" role="alert">
              {error}{' '}
              <button
                className="button"
                onClick={() => {
                  setError('');
                  setReload((n) => n + 1);
                }}
              >
                Reload course
              </button>
            </p>
          )}
        </main>
      </div>
      {tutor.dialog}
    </>
  );
}
