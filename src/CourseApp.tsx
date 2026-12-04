import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { backend, nativeApp } from './backend';
import { Icon } from './icons';
import type { CourseBootstrap } from './types';
import { courseApi, type Course } from './course-api';
import { lesson, type CourseProgress } from './course-lesson-api';
import { CourseForm } from './CourseForm';
import { materialsApi, type CourseImportState, type ImportProgress } from './course-materials-api';
import type { CourseScreen } from './CourseRoom';
import './courses.css';

const Room = lazy(() => import('./CourseRoom').then((m) => ({ default: m.CourseRoom })));
const Settings = lazy(() => import('./CoursePreferences').then((m) => ({ default: m.CourseSettings })));
type Screen = CourseScreen | 'home' | 'settings';
const blank = (): Course => ({ id: crypto.randomUUID(), title: '', goal: '', examDate: null, minutes: null });
export default function CourseApp() {
  const [data, setData] = useState<CourseBootstrap | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [current, setCurrent] = useState('');
  const [screen, setScreen] = useState<Screen>('home');
  const [first, setFirst] = useState<string | null>(null);
  const [topic, setTopic] = useState('');
  const [form, setForm] = useState<{ item: Course; edit: boolean; ticket?: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [importState, setImportState] = useState<CourseImportState | null>(null);
  const importInFlight = useRef(false);
  const [latest, setLatest] = useState<CourseProgress | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [startupError, setStartupError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const course = courses.find((c) => c.id === current);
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
    setCourses((old) => [c, ...old.filter((x) => x.id !== c.id)]);
    setFirst(start);
    setCurrent(c.id);
    setScreen(to);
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
  const openForm = (ticket?: string) => {
    setForm({
      item: { ...blank(), title: topic.trim().slice(0, 80), goal: topic.trim() },
      edit: false,
      ticket,
    });
  };
  const importMaterials = async (projectId: string, ticket?: string) => {
    if (importInFlight.current) return;
    importInFlight.current = true;
    setImportState({ projectId, busy: true, progress: '', results: [], error: '' });
    try {
      const results = await materialsApi.add(projectId, ticket);
      setImportState({ projectId, busy: false, progress: '', results, error: '' });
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
      ({ projectId, index, total, name }) =>
        setImportState((old) =>
          old?.busy && old.projectId === projectId
            ? { ...old, progress: index + ' of ' + total + ' · ' + name }
            : old,
        ),
    );
    return () => {
      void off.then((fn) => fn());
    };
  }, []);
  const drop = useRef<(ticket: string) => void>(() => {});
  drop.current = (ticket) => {
    if (busy || importInFlight.current || form || screen === 'settings') {
      setNotice('Finish the current action, then drop the files again.');
      return;
    }
    if (course && screen !== 'home') {
      setScreen('materials');
      void importMaterials(course.id, ticket);
    } else openForm(ticket);
  };
  useEffect(() => {
    let active = true;
    const off = backend.listen<string>('file-drop', (t) => {
      if (active) drop.current(t);
    });
    return () => {
      active = false;
      void off.then((fn) => fn());
    };
  }, []);
  const nav = (to: CourseScreen) => {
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
    setScreen('home');
    setFirst(null);
    setNotice('');
  };
  const nextStudy = latest?.concepts.find((c) => c.name === latest.nextConcept);
  const futureReview = nextStudy?.dueAt && nextStudy.dueAt > Date.now() ? nextStudy.dueAt : null;
  const welcome = (
    <main className="course-page course-welcome">
      <div className="course-mark">
        <img
          src={theme === 'dark' ? '/branding/melly-white-on-black.png' : '/branding/melly-black-on-white.png'}
          alt=""
        />
      </div>
      <h1>What do you want to understand?</h1>
      <form
        className="course-topic"
        onSubmit={(e) => {
          e.preventDefault();
          void startTopic();
        }}
      >
        <label className="course-sr" htmlFor="course-topic">
          What do you want to understand?
        </label>
        <input
          id="course-topic"
          ref={input}
          placeholder="A topic, a question, or a skill…"
          value={topic}
          maxLength={1000}
          onChange={(e) => setTopic(e.target.value)}
        />
        <button
          className="button primary"
          disabled={!topic.trim() || busy || !data}
          aria-label="Start learning"
        >
          Start learning
          <Icon name="right" />
        </button>
      </form>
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
      <div className="course-create-row">
        <button className="button" disabled={!data} onClick={() => openForm()}>
          <Icon name="plus" />
          Create a course
        </button>
        <span>or drop your course materials here</span>
      </div>
    </main>
  );
  return (
    <div className={'course-app' + (collapsed ? ' rail-hidden' : '')}>
      <aside aria-label="Study navigation" className="course-rail">
        <div className="course-brand" data-tauri-drag-region>
          <button onClick={home} aria-label="Melly home">
            Melly
          </button>
          <button className="icon-button" aria-label="Hide sidebar" onClick={() => setCollapsed(true)}>
            <Icon name="sidebar" />
          </button>
        </div>
        <nav aria-label="Study">
          <button
            aria-current={screen === 'learn' || screen === 'home' ? 'page' : undefined}
            onClick={() => nav('learn')}
          >
            <Icon name="book" />
            Learn
          </button>
          <button aria-current={screen === 'progress' ? 'page' : undefined} onClick={() => nav('progress')}>
            <Icon name="path" />
            Progress
          </button>
          <button aria-current={screen === 'review' ? 'page' : undefined} onClick={() => nav('review')}>
            <Icon name="clock" />
            Review
          </button>
        </nav>
        {courses.length > 0 && (
          <select
            className="compact-course-picker"
            aria-label="Switch course"
            value={screen === 'home' || screen === 'settings' ? '' : current}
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
        <div className="course-list-heading">
          <h2>Courses</h2>
          <button className="icon-button" aria-label="Create a course" onClick={() => openForm()}>
            <Icon name="plus" />
          </button>
        </div>
        <div className="course-list">
          {courses.map((c) => (
            <button
              key={c.id}
              aria-current={
                c.id === current && screen !== 'home' && screen !== 'settings' ? 'true' : undefined
              }
              onClick={() => void jump(c).catch((e) => setNotice(String(e)))}
            >
              {c.title}
            </button>
          ))}
        </div>
        <div className="course-rail-foot">
          <button onClick={home}>
            <Icon name="edit" />
            New topic
          </button>
          <button
            aria-current={screen === 'settings' ? 'page' : undefined}
            onClick={() => setScreen('settings')}
          >
            <Icon name="settings" />
            Settings
          </button>
          {!nativeApp && <small>Synthetic browser preview</small>}
        </div>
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
        {screen === 'home' ? (
          <>
            <header className="course-bar" data-tauri-drag-region>
              <span>Learn</span>
            </header>
            <div className="course-scroll">{welcome}</div>
          </>
        ) : screen === 'settings' && data ? (
          <>
            <header className="course-bar" data-tauri-drag-region>
              <span>Settings</span>
            </header>
            <div className="course-scroll">
              <Suspense fallback={<p>Opening settings…</p>}>
                <Settings data={data} theme={theme} refresh={refresh} report={setNotice} />
              </Suspense>
            </div>
          </>
        ) : course ? (
          <Suspense fallback={<p className="course-loading">Opening course…</p>}>
            <Room
              key={course.id}
              course={course}
              screen={screen === 'settings' ? 'learn' : screen}
              go={setScreen}
              provider={provider}
              model={data?.settings.defaultModel || ''}
              settings={() => setScreen('settings')}
              revision={revision}
              importState={importState?.projectId === course.id ? importState : null}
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
      </section>
      {form && (
        <CourseForm
          key={form.item.id}
          title={form.edit ? 'Course details' : 'Create a course'}
          initial={form.item}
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
