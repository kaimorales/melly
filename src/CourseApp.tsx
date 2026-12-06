import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { backend, nativeApp } from './backend';
import { courseApi, type Course } from './course-api';
import { CourseChatMenu, DeleteCourseChatDialog, RenameCourseChatDialog } from './CourseChatMenu';
import { CourseForm } from './CourseForm';
import { CourseHome } from './CourseHome';
import { materialsApi, type CourseImportState, type ImportProgress } from './course-materials-api';
import type { ClassLaunch, ClassMode } from './CourseRoom';
import { workspaceApi, type CourseChatSummary, type CourseOverview } from './course-workspace-api';
import { Icon } from './icons';
import type { CourseBootstrap } from './types';
import './courses.css';

const Room = lazy(() => import('./CourseRoom').then((m) => ({ default: m.CourseRoom })));
const Settings = lazy(() => import('./CoursePreferences').then((m) => ({ default: m.CourseSettings })));

const blank = (): Course => ({ id: crypto.randomUUID(), title: '', goal: '', examDate: null, minutes: null });

export default function CourseApp() {
  const [data, setData] = useState<CourseBootstrap | null>(null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [current, setCurrent] = useState('');
  const [activeView, setActiveView] = useState<'home' | 'class'>('home');
  const [launch, setLaunch] = useState<ClassLaunch>({ mode: 'hub', nonce: 0 });
  const launchSeq = useRef(0);

  const [overview, setOverview] = useState<CourseOverview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(false);
  const [chatsByCourse, setChatsByCourse] = useState<Record<string, CourseChatSummary[]>>({});
  const [expandedClasses, setExpandedClasses] = useState<Record<string, boolean>>({});
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [chatMenu, setChatMenu] = useState<{
    courseId: string;
    chat: CourseChatSummary;
    anchor: HTMLElement;
    point?: { x: number; y: number };
  } | null>(null);
  const [deletingChat, setDeletingChat] = useState<{
    courseId: string;
    chat: CourseChatSummary;
  } | null>(null);
  const [renamingChat, setRenamingChat] = useState<{
    courseId: string;
    chat: CourseChatSummary;
  } | null>(null);

  const [preferences, setPreferences] = useState(false);
  const [fileDrag, setFileDrag] = useState(false);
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
  const [collapsed, setCollapsed] = useState(false);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [startupError, setStartupError] = useState('');

  const course = courses.find((c) => c.id === current);

  const consumeOpenFile = useCallback(() => {
    setImportState((old) => (old?.openFileId ? { ...old, openFileId: undefined } : old));
  }, []);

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

  const loadOverview = useCallback(async () => {
    setOverviewLoading(true);
    try {
      const next = await workspaceApi.overview();
      setOverview(next);
    } catch (e) {
      setNotice(String(e));
    } finally {
      setOverviewLoading(false);
    }
  }, []);

  const loadCourseChats = useCallback(async (courseId: string) => {
    try {
      const items = await workspaceApi.chats(courseId);
      setChatsByCourse((prev) => ({ ...prev, [courseId]: items }));
    } catch {
      // Keep sidebar calm if a background chat list fetch fails.
    }
  }, []);

  useEffect(() => {
    if (activeView === 'home' || revision > 0) {
      void loadOverview();
    }
  }, [activeView, revision, loadOverview]);

  useEffect(() => {
    const ids = new Set<string>();
    if (current) ids.add(current);
    for (const [id, open] of Object.entries(expandedClasses)) {
      if (open) ids.add(id);
    }
    for (const id of ids) {
      void loadCourseChats(id);
    }
  }, [current, expandedClasses, revision, loadCourseChats]);

  useEffect(() => {
    let live = true;
    setImportRecovery(null);
    if (current) {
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
    }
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

  const openClass = useCallback(
    async (c: Course, mode: ClassMode = 'hub', chatId?: string, warmup = false) => {
      await courseApi.open(c.id);
      importVisit.current++;
      consumeOpenFile();
      setCourses((old) => [c, ...old.filter((x) => x.id !== c.id)]);
      setCurrent(c.id);
      setActiveView('class');
      setExpandedClasses((prev) => ({ ...prev, [c.id]: true }));
      setLaunch({ mode, chatId, warmup, nonce: ++launchSeq.current });
      setActiveChatId(mode === 'chat' ? (chatId ?? null) : null);
      setPreferences(false);
      setNotice('');
      void loadCourseChats(c.id);
    },
    [consumeOpenFile, loadCourseChats],
  );

  const importMaterials = useCallback(async (projectId: string, ticket?: string) => {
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
  }, []);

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

  const save = async (item: Course, create: boolean, ticket?: string) => {
    const saved = await courseApi.save(item, create);
    setRevision((n) => n + 1);
    await openClass(saved, ticket ? 'files' : 'hub');
    if (ticket) void importMaterials(saved.id, ticket);
  };

  const openForm = useCallback(() => {
    setForm({
      item: blank(),
      edit: false,
    });
  }, []);

  const chooseFiles = async (ticket?: string) => {
    if (busy || importInFlight.current) return;
    setBusy(true);
    setNotice('');
    try {
      const selection = await courseApi.chooseMaterials(ticket);
      if (!selection) return;
      const { names } = selection;
      const fileTitle =
        names[0]
          .replace(/\.[^.]+$/, '')
          .replaceAll('_', ' ')
          .trim() || names[0];
      const item = {
        ...blank(),
        title: Array.from(fileTitle).slice(0, 80).join(''),
      };
      if (names.length === 1) {
        await save(item, true, selection.ticket);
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
    if (course && activeView === 'class') {
      setLaunch({ mode: 'files', nonce: ++launchSeq.current });
      void importMaterials(course.id, ticket);
    } else {
      void chooseFiles(ticket);
    }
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

  const home = useCallback(() => {
    setPreferences(false);
    setActiveView('home');
    setCurrent('');
    setActiveChatId(null);
    setNotice('');
  }, []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || form || document.querySelector('[aria-modal="true"]'))
        return;
      const letter = e.key.toLowerCase();
      if (letter === 'n') {
        e.preventDefault();
        setPreferences(false);
        if (activeView === 'class' && course) {
          setLaunch({ mode: 'chat', nonce: ++launchSeq.current });
          setActiveChatId(null);
        } else {
          openForm();
        }
      } else if (letter === 'h') {
        e.preventDefault();
        home();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [activeView, course, form, home, openForm]);

  const menuChat =
    chatMenu && expandedClasses[chatMenu.courseId]
      ? (chatsByCourse[chatMenu.courseId]?.find((item) => item.id === chatMenu.chat.id) ??
        chatMenu.chat)
      : null;

  const provider = data?.providers.find(
    (p) =>
      p.id === data.settings.defaultProvider &&
      p.configured &&
      !p.disabledReason &&
      (!nativeApp || p.id !== 'mock'),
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
          <button type="button" onClick={home} aria-label="Melly home">
            Melly
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Hide sidebar"
            onClick={() => setCollapsed(true)}
          >
            <Icon name="sidebar" />
          </button>
        </div>

        <nav className="nav" aria-label="Study">
          <button
            type="button"
            className="nav-row"
            aria-current={!preferences && activeView === 'home' ? 'page' : undefined}
            onClick={home}
          >
            <Icon name="home" />
            Home
          </button>
        </nav>

        {courses.length > 0 && (
          <select
            className="compact-course-picker"
            aria-label="Switch class"
            value={activeView === 'home' || preferences ? '' : current}
            onChange={(e) => {
              const selected = courses.find((c) => c.id === e.target.value);
              if (selected) void openClass(selected, 'hub').catch((err) => setNotice(String(err)));
            }}
          >
            <option value="" disabled>
              Classes
            </option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        )}

        <div className="section-label course-list-heading">
          <h2>Classes</h2>
          <button type="button" className="icon-button" aria-label="Add a class" onClick={openForm}>
            <Icon name="plus" />
          </button>
        </div>

        <div className="sidebar-list course-list" onScroll={() => setChatMenu(null)}>
          {courses.map((c) => {
            const isActiveClass = activeView === 'class' && c.id === current && !preferences;
            const isExpanded = !!expandedClasses[c.id];
            const chats = chatsByCourse[c.id] ?? [];

            return (
              <div key={c.id} className="folder-wrap">
                <div
                  className={'folder' + (isActiveClass ? ' selected' : '')}
                  aria-current={isActiveClass ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className="folder-toggle"
                    aria-label={(isExpanded ? 'Collapse ' : 'Expand ') + c.title}
                    aria-expanded={isExpanded}
                    onClick={() =>
                      setExpandedClasses((prev) => ({ ...prev, [c.id]: !isExpanded }))
                    }
                  >
                    <Icon name="chevron" className="chevron" />
                  </button>
                  <button
                    type="button"
                    className="folder-main"
                    onClick={() => void openClass(c, 'hub').catch((e) => setNotice(String(e)))}
                  >
                    <Icon name="folder" className="folder-icon" />
                    <span>{c.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-button folder-options"
                    aria-label={'New chat in ' + c.title}
                    title="New chat"
                    onClick={() =>
                      void openClass(c, 'chat').catch((e) => setNotice(String(e)))
                    }
                  >
                    <Icon name="plus" />
                  </button>
                </div>

                {isExpanded && chats.length > 0 && (
                  <div className="folder-chats">
                    {chats.map((chat) => {
                      const selectedChat = isActiveClass && activeChatId === chat.id;
                      const menuOpen = chatMenu?.chat.id === chat.id;
                      return (
                        <div
                          key={chat.id}
                          className={'chat-row-wrap nested' + (menuOpen ? ' menu-open' : '')}
                        >
                          <button
                            type="button"
                            className={'chat-row' + (selectedChat ? ' selected' : '')}
                            onClick={() =>
                              void openClass(c, 'chat', chat.id).catch((e) => setNotice(String(e)))
                            }
                            onContextMenu={(event) => {
                              event.preventDefault();
                              setChatMenu({
                                courseId: c.id,
                                chat,
                                anchor: event.currentTarget,
                                point: { x: event.clientX, y: event.clientY },
                              });
                            }}
                            onKeyDown={(event) => {
                              if (
                                event.key === 'ContextMenu' ||
                                (event.shiftKey && event.key === 'F10')
                              ) {
                                event.preventDefault();
                                setChatMenu({
                                  courseId: c.id,
                                  chat,
                                  anchor: event.currentTarget,
                                });
                              }
                            }}
                          >
                            <span>{chat.title}</span>
                          </button>
                          <button
                            type="button"
                            className="icon-button chat-row-options"
                            aria-label={'Chat options for ' + chat.title}
                            aria-expanded={menuOpen}
                            aria-haspopup="menu"
                            onClick={(event) => {
                              setChatMenu(
                                menuOpen
                                  ? null
                                  : { courseId: c.id, chat, anchor: event.currentTarget },
                              );
                            }}
                          >
                            <Icon name="more" className="small" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="course-rail-bottom">
          <button
            type="button"
            className="nav-row"
            aria-current={preferences ? 'page' : undefined}
            onClick={() => setPreferences(true)}
          >
            <Icon name="settings" />
            Settings
          </button>
          {!nativeApp && <div className="sidebar-foot course-rail-foot">Synthetic browser preview</div>}
        </div>
      </aside>

      <section className="course-main">
        {collapsed && (
          <button
            type="button"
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
            <button
              type="button"
              className="icon-button"
              aria-label="Dismiss message"
              onClick={() => setNotice('')}
            >
              <Icon name="close" />
            </button>
          </div>
        )}
        {startupError && (
          <div className="course-error" role="alert">
            {startupError}
            <button
              type="button"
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
              {activeView === 'home' ? 'Study these files' : 'Add to ' + (course?.title || 'class files')}
            </span>
          </div>
        )}

        {preferences && data && (
          <>
            <header className="main-header course-bar course-preferences-header" data-tauri-drag-region>
              <button
                type="button"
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
              <Suspense fallback={<p className="course-loading">Opening settings…</p>}>
                <Settings data={data} theme={theme} refresh={refresh} report={setNotice} />
              </Suspense>
            </div>
          </>
        )}

        <div className="course-pane" hidden={preferences && !!data}>
          {activeView === 'home' ? (
            <CourseHome
              overview={overview}
              loading={overviewLoading}
              busy={busy}
              configured={!!provider}
              onAddClass={openForm}
              onOpenClass={(c, target) =>
                void openClass(c, target ?? 'hub').catch((e) => setNotice(String(e)))
              }
              onStartWarmup={(c) =>
                void openClass(c, 'quiz', undefined, true).catch((e) => setNotice(String(e)))
              }
              onAddFiles={() => void chooseFiles()}
            />
          ) : course ? (
            <Suspense fallback={<p className="course-loading">Opening class…</p>}>
              <Room
                key={course.id}
                course={course}
                launch={launch}
                visible={!(preferences && !!data)}
                provider={provider}
                model={data?.settings.defaultModel || ''}
                settings={() => setPreferences(true)}
                revision={revision}
                importState={shownImport}
                consumeOpenFile={consumeOpenFile}
                importBusy={!!importState?.busy}
                addFiles={() => void importMaterials(course.id)}
                details={() => setForm({ item: course, edit: true })}
                onWorkspaceChange={() => void loadOverview()}
                onChatsChange={(courseId) => void loadCourseChats(courseId)}
                onActiveChatChange={setActiveChatId}
              />
            </Suspense>
          ) : (
            <main className="course-page">
              <h1>Home</h1>
              <p>Pick a class from the sidebar or add a new one to get started.</p>
              <button type="button" className="button" onClick={openForm}>
                Add a class
              </button>
            </main>
          )}
        </div>
      </section>

      {chatMenu && menuChat && (
        <CourseChatMenu
          chat={menuChat}
          anchor={chatMenu.anchor}
          point={chatMenu.point}
          onRename={(target) => setRenamingChat({ courseId: chatMenu.courseId, chat: target })}
          onDelete={(target) => setDeletingChat({ courseId: chatMenu.courseId, chat: target })}
          onClose={() => setChatMenu(null)}
        />
      )}

      {deletingChat && (
        <DeleteCourseChatDialog
          chat={deletingChat.chat}
          onClose={() => setDeletingChat(null)}
          onDelete={async (target) => {
            const { courseId } = deletingChat;
            await workspaceApi.deleteChat(courseId, target.id);
            setChatsByCourse((prev) => ({
              ...prev,
              [courseId]: (prev[courseId] ?? []).filter((item) => item.id !== target.id),
            }));
            if (activeView === 'class' && current === courseId && activeChatId === target.id) {
              setActiveChatId(null);
              setLaunch({ mode: 'hub', nonce: ++launchSeq.current });
            }
            setRevision((n) => n + 1);
          }}
        />
      )}

      {renamingChat && (
        <RenameCourseChatDialog
          chat={renamingChat.chat}
          onClose={() => setRenamingChat(null)}
          onRename={async (nextTitle) => {
            const { courseId, chat } = renamingChat;
            const updated = await workspaceApi.renameChat(courseId, chat.id, nextTitle);
            setChatsByCourse((prev) => ({
              ...prev,
              [courseId]: (prev[courseId] ?? []).map((item) =>
                item.id === chat.id ? updated : item,
              ),
            }));
            setRevision((n) => n + 1);
          }}
        />
      )}

      {form && (
        <CourseForm
          key={form.item.id}
          title={form.edit ? 'Class settings' : 'Add a class'}
          initial={form.item}
          files={form.names}
          close={() => setForm(null)}
          existing={form.edit ? [] : (data?.folders || []).filter((f) => !courses.some((c) => c.id === f.id))}
          adopt={async (id) => {
            const f = data?.folders.find((item) => item.id === id);
            if (f) await save({ ...blank(), id, title: f.title }, false, form.ticket);
          }}
          save={(item) => save(item, !form.edit, form.ticket)}
        />
      )}
    </div>
  );
}
