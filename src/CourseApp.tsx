import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { backend, nativeApp } from './backend';
import { Icon, ProviderIcon } from './icons';
import type { CourseBootstrap } from './types';
import { courseApi, type Course } from './course-api';
import { lesson, type CourseProgress } from './course-lesson-api';
import { CourseForm } from './CourseForm';
import { materialsApi, type CourseImportState, type ImportProgress } from './course-materials-api';
import type { CourseScreen } from './CourseRoom';
import './courses.css';

const Room = lazy(() => import('./CourseRoom').then((m) => ({ default: m.CourseRoom })));
const Settings = lazy(() => import('./CoursePreferences').then((m) => ({ default: m.CourseSettings })));
type Screen = CourseScreen | 'home';
const blank = (): Course => ({ id: crypto.randomUUID(), title: '', goal: '', examDate: null, minutes: null });
export default function CourseApp() {
  const [data, setData] = useState<CourseBootstrap | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [current, setCurrent] = useState('');
  const [screen, setScreen] = useState<Screen>('home');
  const [preferences, setPreferences] = useState(false);
  const [fileDrag, setFileDrag] = useState(false);
  const [first, setFirst] = useState<string | null>(null);
  const [topic, setTopic] = useState('');
  const [form, setForm] = useState<{ item: Course; edit: boolean; ticket?: string; names?: string[] } | null>(
    null,
  );
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [importState, setImportState] = useState<CourseImportState | null>(null);
  const [importRecovery, setImportRecovery] = useState<CourseImportState | null>(null);
  const importInFlight = useRef(false);
  const importVisit = useRef(0);
  const consumeOpenFile = useCallback(() => {
    setImportState((old) => (old?.openFileId ? { ...old, openFileId: undefined } : old));
  }, []);
  const [latest, setLatest] = useState<CourseProgress | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [startupError, setStartupError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const course = courses.find((c) => c.id === current);
  useEffect(() => {
    let live = true;
    setImportRecovery(null);
    if (current)
      void materialsApi
        .pending(current)
        .then((pending) => {
          if (!live || !pending) return;
          const message =
            pending < 0
              ? 'The last import was interrupted. Choose any missing files again.'
              : (pending === 1 ? 'One file needs' : pending + ' files need') + ' to be added again.';
          setImportRecovery({ projectId: current, busy: false, results: [], progress: '', error: message });
        })
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [current, revision]);
  const shownImport =
    importState?.projectId === current &&
    (importState.busy || importState.error || importState.results.length)
      ? importState
      : importRecovery?.projectId === current
        ? importRecovery
        : null;
  const refresh = useCallback(async () => {
    const [b, c] = await Promise.all([backend.invoke<CourseBootstrap>('course_bootstrap'), courseApi.list()]);
    setData(b);
    setCourses(c);
    setStartupError('');
    return b;
  }, []);
  useEffect(() => {
    void refresh()
      .then(() => (nativeApp ? backend.invoke('frontend_ready') : undefined))
      .catch((e) => setStartupError(String(e)));
  }, [refresh]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  const theme =
    data?.settings.theme === 'system' || !data ? (systemDark ? 'dark' : 'light') : data.settings.theme;
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.setProperty('--message-font', (data?.settings.fontSize || 16) + 'px');
    root.dataset.reduceMotion = String(!!data?.settings.reduceMotion);
  }, [theme, data?.settings.fontSize, data?.settings.reduceMotion]);
  const recent = courses[0];
  useEffect(() => {
    let active = true;
    if (screen === 'home' && recent)
      lesson
        .progress(recent.id)
        .then((p) => {
          if (active) setLatest(p);
        })
        .catch(() => {
          if (active) setLatest(null);
        });
    else setLatest(null);
    return () => {
      active = false;
    };
  }, [screen, recent?.id, revision]);
  const jump = async (c: Course, to: Screen = 'learn', start: string | null = null) => {
    await courseApi.open(c.id);
    importVisit.current++;
    consumeOpenFile();
    setCourses((old) => [c, ...old.filter((x) => x.id !== c.id)]);
    setFirst(start);
    setCurrent(c.id);
    setScreen(to);
    setPreferences(false);
    setNotice('');
  };
  const save = async (item: Course, create: boolean, ticket?: string) => {
    const saved = await courseApi.save(item, create);
    await jump(saved, ticket ? 'materials' : 'learn');
    if (ticket) void importMaterials(saved.id, ticket);
  };
  const startTopic = async () => {
    const goal = topic.trim();
    if (!goal || busy) return;
    setBusy(true);
    try {
      const item = await courseApi.save(
        { ...blank(), title: Array.from(goal).slice(0, 80).join(''), goal },
        true,
      );
      await jump(item, 'learn', item.title);
      setTopic('');
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };
  const openForm = () => {
    setForm({
      item: { ...blank(), title: topic.trim().slice(0, 80), goal: topic.trim() },
      edit: false,
    });
  };
  const importMaterials = async (projectId: string, ticket?: string) => {
    if (importInFlight.current) return;
    importInFlight.current = true;
    const visit = importVisit.current;
    setImportState({ projectId, busy: true, progress: '', results: [], error: '' });
    try {
      const results = await materialsApi.add(projectId, ticket);
      const imported = results.length === 1 && results[0].status !== 'failed' ? results[0] : null;
      const openFileId =
        visit === importVisit.current && imported && /\.pdf$/i.test(imported.name)
          ? (imported.fileId ?? undefined)
          : undefined;
      setImportState({ projectId, busy: false, progress: '', results, error: '', openFileId });
      if (results.length) setRevision((n) => n + 1);
    } catch (e) {
      setImportState({ projectId, busy: false, progress: '', results: [], error: String(e) });
    } finally {
      importInFlight.current = false;
    }
  };
  useEffect(() => {
    const off = backend.listen<ImportProgress>(
      'course-import-progress',
      ({ projectId, index, total, name, page, pages }) =>
        setImportState((old) =>
          old?.busy && old.projectId === projectId
            ? {
                ...old,
                progress:
                  (total > 1 ? index + ' of ' + total + ' · ' : '') +
                  name +
                  (page && pages ? ' · Reading page ' + page + ' of ' + pages : ''),
              }
            : old,
        ),
    );
    return () => {
      void off.then((fn) => fn());
    };
  }, []);
  const chooseFiles = async (ticket?: string) => {
    if (busy || importInFlight.current) return;
    setBusy(true);
    setNotice('');
    try {
      const selection = await courseApi.chooseMaterials(ticket);
      if (!selection) return;
      const { names } = selection;
      const goal = topic.trim();
      const fileTitle =
        names[0]
          .replace(/\.[^.]+$/, '')
          .replaceAll('_', ' ')
          .trim() || names[0];
      const item = {
        ...blank(),
        goal,
        title: Array.from(goal || fileTitle)
          .slice(0, 80)
          .join(''),
      };
      if (names.length === 1 || goal) {
        await save(item, true, selection.ticket);
        setTopic('');
      } else {
        setForm({ item: { ...item, title: '' }, edit: false, ticket: selection.ticket, names });
      }
    } catch (e) {
      setNotice(String(e));
    } finally {
      setBusy(false);
    }
  };
  const drop = useRef<(ticket: string) => void>(() => {});
  drop.current = (ticket) => {
    if (busy || importInFlight.current || form || preferences) {
      setNotice('Finish the current action, then drop the files again.');
      return;
    }
    if (course && screen !== 'home') {
      setScreen('materials');
      void importMaterials(course.id, ticket);
    } else void chooseFiles(ticket);
  };
  useEffect(() => {
    let active = true;
    const dragging = backend.listen<boolean>('file-drag', (value) => {
      if (active) setFileDrag(value);
    });
    const off = backend.listen<string>('file-drop', (t) => {
      if (active) {
        setFileDrag(false);
        drop.current(t);
      }
    });
    return () => {
      active = false;
      void dragging.then((fn) => fn());
      void off.then((fn) => fn());
    };
  }, []);
  const nav = (to: CourseScreen) => {
    setPreferences(false);
    if (course && screen !== 'home') {
      setScreen(to);
    } else if (recent) {
      void jump(recent, to).catch((e) => setNotice(String(e)));
    } else if (to === 'learn') setScreen('home');
    else {
      setScreen(to);
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || form || document.querySelector('[aria-modal="true"]'))
        return;
      const dest = ({ '1': 'learn', '2': 'progress', '3': 'review' } as Record<string, CourseScreen>)[e.key];
      if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setPreferences(false);
        setScreen('home');
        requestAnimationFrame(() => input.current?.focus());
      } else if (dest) {
        e.preventDefault();
        nav(dest);
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const provider = data?.providers.find(
    (p) =>
      p.id === data.settings.defaultProvider &&
      p.configured &&
      !p.disabledReason &&
      (!nativeApp || p.id !== 'mock'),
  );
  const home = () => {
    setPreferences(false);
    setScreen('home');
    setFirst(null);
    setNotice('');
  };
  const nextStudy = latest?.concepts.find((c) => c.name === latest.nextConcept);
  const futureReview = nextStudy?.dueAt && nextStudy.dueAt > Date.now() ? nextStudy.dueAt : null;
  const welcome = (
    <main className="course-home">
      <div className="course-scroll">
        <div className="empty-state course-home-prompt">
          <h1>What do you want to understand?</h1>
          <button className="button" disabled={!data || busy} onClick={() => openForm()}>
            <Icon name="folder" /> Create a course
          </button>
          {recent && (
            <section className="course-resume">
              <small>Continue studying</small>
              <h2>{latest?.nextConcept || recent.title}</h2>
              <p>
                {latest?.nextConcept && latest.nextConcept !== recent.title ? recent.title + ' · ' : ''}
                {latest?.dueCount
                  ? latest.dueCount +
                    (latest.dueCount === 1 ? ' concept is' : ' concepts are') +
                    ' due for review'
                  : futureReview
                    ? 'Next review on ' +
                      new Date(futureReview).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })
                    : 'Pick up your course'}
              </p>
              <button
                className="button primary"
                onClick={() =>
                  void jump(recent, latest?.dueCount ? 'review' : futureReview ? 'progress' : 'learn').catch(
                    (e) => setNotice(String(e)),
                  )
                }
              >
                {latest?.dueCount ? 'Review now' : futureReview ? 'View progress' : 'Resume course'}
                <Icon name="right" />
              </button>
            </section>
          )}
        </div>
      </div>
      <div className="composer-area">
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void startTopic();
          }}
        >
          <label htmlFor="course-topic" className="course-sr">
            What do you want to understand?
          </label>
          <textarea
            id="course-topic"
            ref={input}
            rows={2}
            maxLength={1000}
            placeholder="Ask a question or drop a PDF"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void startTopic();
              }
            }}
          />
          <div className="composer-controls">
            <button
              type="button"
              className="round-control learning-sources-trigger"
              disabled={!data || busy || !!importState?.busy}
              onClick={() => void chooseFiles()}
            >
              <Icon name="plus" /> Open files…
            </button>
            <button
              type="button"
              className="course-tutor-pill"
              onClick={() => setPreferences(true)}
              title="Change lesson tutor in Settings"
              aria-label="Choose lesson tutor"
            >
              {provider && <ProviderIcon id={provider.id} theme={theme} small />}
              <span>{provider ? data?.settings.defaultModel : 'Choose tutor'}</span>
              <Icon name="down" />
            </button>
            <button
              className="round-control send"
              disabled={!topic.trim() || busy || !data}
              title="Start learning"
              aria-label="Start learning"
            >
              <Icon name="up" />
            </button>
          </div>
        </form>
      </div>
    </main>
  );
  return (
    <div
      className={
        'app course-app ' +
        (nativeApp ? 'native' : 'browser-preview') +
        (collapsed ? ' rail-hidden sidebar-hidden' : '')
      }
    >
      <aside aria-label="Study navigation" className="sidebar course-rail">
        <div className="chrome course-brand" data-tauri-drag-region>
          <button onClick={home} aria-label="Melly home">
            Melly
          </button>
          <button className="icon-button" aria-label="Hide sidebar" onClick={() => setCollapsed(true)}>
            <Icon name="sidebar" />
          </button>
        </div>
        <nav className="nav" aria-label="Study">
          <button className="nav-row" onClick={home}>
            <Icon name="edit" />
            New topic
          </button>
          <button
            className="nav-row"
            aria-current={!preferences && (screen === 'learn' || screen === 'home') ? 'page' : undefined}
            onClick={() => nav('learn')}
          >
            <Icon name="book" />
            Learn
          </button>
          <button
            className="nav-row"
            aria-current={!preferences && screen === 'progress' ? 'page' : undefined}
            onClick={() => nav('progress')}
          >
            <Icon name="path" />
            Progress
          </button>
          <button
            className="nav-row"
            aria-current={!preferences && screen === 'review' ? 'page' : undefined}
            onClick={() => nav('review')}
          >
            <Icon name="clock" />
            Review
          </button>
          <button
            className="nav-row"
            aria-current={preferences ? 'page' : undefined}
            onClick={() => setPreferences(true)}
          >
            <Icon name="settings" />
            Settings
          </button>
        </nav>
        {courses.length > 0 && (
          <select
            className="compact-course-picker"
            aria-label="Switch course"
            value={screen === 'home' || preferences ? '' : current}
            onChange={(e) => {
              const selected = courses.find((c) => c.id === e.target.value);
              if (selected) void jump(selected).catch((err) => setNotice(String(err)));
            }}
          >
            <option value="" disabled>
              Courses
            </option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}
        <div className="section-label course-list-heading">
          <h2>Courses</h2>
          <button className="icon-button" aria-label="Create a course" onClick={() => openForm()}>
            <Icon name="plus" />
          </button>
        </div>
        <div className="sidebar-list course-list">
          {courses.map((c) => (
            <button
              key={c.id}
              aria-current={c.id === current && screen !== 'home' && !preferences ? 'true' : undefined}
              onClick={() => void jump(c).catch((e) => setNotice(String(e)))}
            >
              <Icon name="folder" />
              <span>{c.title}</span>
            </button>
          ))}
        </div>
        {!nativeApp && <div className="sidebar-foot course-rail-foot">Synthetic browser preview</div>}
      </aside>
      <section className="course-main">
        {collapsed && (
          <button
            className="course-restore icon-button"
            aria-label="Show sidebar"
            onClick={() => setCollapsed(false)}
          >
            <Icon name="sidebar" />
          </button>
        )}
        {notice && (
          <div className="course-notice" role="status">
            {notice}
            <button className="icon-button" aria-label="Dismiss message" onClick={() => setNotice('')}>
              <Icon name="close" />
            </button>
          </div>
        )}
        {startupError && (
          <div className="course-error" role="alert">
            {startupError}
            <button
              className="button"
              onClick={() => void refresh().catch((e) => setStartupError(String(e)))}
            >
              Retry
            </button>
          </div>
        )}
        {fileDrag && !form && !preferences && !busy && !importState?.busy && (
          <div className="file-drop-overlay course-drop-target" aria-hidden="true">
            <Icon name="plus" />
            <span>
              {screen === 'home' ? 'Study these files' : 'Add to ' + (course?.title || 'course materials')}
            </span>
          </div>
        )}
        {preferences && data && (
          <>
            <header className="main-header course-bar course-preferences-header" data-tauri-drag-region>
              <button
                className="icon-button"
                aria-label="Back to study"
                title="Back to study"
                onClick={() => setPreferences(false)}
              >
                <Icon name="right" style={{ transform: 'rotate(180deg)' }} />
              </button>
              <span>Settings</span>
            </header>
            <div className="course-scroll">
              <Suspense fallback={<p>Opening settings…</p>}>
                <Settings data={data} theme={theme} refresh={refresh} report={setNotice} />
              </Suspense>
            </div>
          </>
        )}
        <div className="course-pane" hidden={preferences && !!data}>
          {screen === 'home' ? (
            <>
              <header className="main-header course-bar" data-tauri-drag-region>
                <span>Learn</span>
              </header>
              {welcome}
            </>
          ) : course ? (
            <Suspense fallback={<p className="course-loading">Opening course…</p>}>
              <Room
                key={course.id}
                course={course}
                screen={screen}
                go={setScreen}
                provider={provider}
                model={data?.settings.defaultModel || ''}
                settings={() => setPreferences(true)}
                revision={revision}
                importState={shownImport}
                consumeOpenFile={consumeOpenFile}
                importBusy={!!importState?.busy}
                addFiles={() => void importMaterials(course.id)}
                firstTopic={first}
                onConsumed={() => setFirst(null)}
                details={() => setForm({ item: course, edit: true })}
              />
            </Suspense>
          ) : (
            <main className="course-page">
              <h1>{screen === 'review' ? 'Review' : 'Progress'}</h1>
              <p>Choose a course to see your study history.</p>
              <button className="button" onClick={() => openForm()}>
                Create a course
              </button>
            </main>
          )}
        </div>
      </section>
      {form && (
        <CourseForm
          key={form.item.id}
          title={form.edit ? 'Course details' : 'Create a course'}
          initial={form.item}
          files={form.names}
          close={() => setForm(null)}
          existing={form.edit ? [] : (data?.folders || []).filter((f) => !courses.some((c) => c.id === f.id))}
          adopt={async (id) => {
            const f = data?.folders.find((f) => f.id === id);
            if (f) await save({ ...blank(), id, title: f.title }, false, form.ticket);
          }}
          save={(item) => save(item, !form.edit, form.ticket)}
        />
      )}
    </div>
  );
}
