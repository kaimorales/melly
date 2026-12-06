import { useCallback, useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { Course } from './course-api';
import {
  canStudyMaterial,
  materialsApi,
  type CourseImportState,
  type CourseMaterial,
  type MaterialStudyTarget,
} from './course-materials-api';
import { CourseChat, type AttachedChatImage } from './CourseChat';
import { CourseDocument } from './CourseDocument';
import { CourseLectureTranscript } from './CourseLecture';
import { isTimedTranscript, timeLocator } from './course-lecture-api';
import { lesson, type CourseProgress } from './course-lesson-api';
import { CourseMaterials } from './CourseMaterials';
import { CoursePracticeTest } from './CoursePracticeTest';
import { CourseReadingRoom } from './CourseReaderDiscussion';
import { CourseStudyPlan } from './CourseStudyPlan';
import { planApi, type CoursePlan, type ExamAgenda } from './course-plan-api';
import {
  workspaceApi,
  type ChatStreamEvent,
  type CourseChatDetail,
  type CourseChatMessage,
  type CourseChatSummary,
  type CourseQuizSummary,
  type CourseQuizView,
} from './course-workspace-api';
import { Icon, ProviderIcon } from './icons';
import { providerName } from './SettingsView';
import type { ProviderView } from './types';
import { useCourseTutor } from './useCourseTutor';

export type ClassMode = 'hub' | 'chat' | 'quiz' | 'roadmap' | 'files';

export interface ClassLaunch {
  mode: ClassMode;
  chatId?: string;
  warmup?: boolean;
  nonce: number;
}

function examBadge(examDate: string | null): string | null {
  if (!examDate) return null;
  const parts = examDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const exam = new Date(parts[0], parts[1] - 1, parts[2]);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((exam.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return 'Exam today';
  if (days > 0) return days === 1 ? 'Exam in 1 day' : `Exam in ${days} days`;
  return 'Exam passed';
}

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
  launch,
  visible = true,
  provider,
  model,
  settings,
  revision,
  importState,
  importBusy,
  consumeOpenFile,
  addFiles,
  details,
  onWorkspaceChange,
  onChatsChange,
  onActiveChatChange,
}: {
  course: Course;
  launch?: ClassLaunch;
  visible?: boolean;
  provider?: ProviderView;
  model: string;
  settings: () => void;
  revision: number;
  importState: CourseImportState | null;
  importBusy: boolean;
  consumeOpenFile: () => void;
  addFiles: () => void;
  details: () => void;
  onWorkspaceChange?: () => void;
  onChatsChange?: (courseId: string) => void;
  onActiveChatChange?: (chatId: string | null) => void;
}) {
  const [mode, setMode] = useState<ClassMode>(launch?.mode ?? 'hub');
  const [progress, setProgress] = useState<CourseProgress | null>(null);
  const [plan, setPlan] = useState<CoursePlan | null>(null);
  const [agenda, setAgenda] = useState<ExamAgenda | null>(null);
  const [files, setFiles] = useState<CourseMaterial[] | null>(null);
  const [filesError, setFilesError] = useState('');
  const [chats, setChats] = useState<CourseChatSummary[]>([]);
  const [quizzes, setQuizzes] = useState<CourseQuizSummary[]>([]);

  const [activeChatId, setActiveChatId] = useState<string | null>(launch?.chatId ?? null);
  const [chatDetail, setChatDetail] = useState<CourseChatDetail | null>(null);
  const [chatDraft, setChatDraft] = useState('');
  const [hubPrompt, setHubPrompt] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [chatError, setChatError] = useState('');

  const [activeQuiz, setActiveQuiz] = useState<CourseQuizView | null>(null);
  const [studySource, setStudySource] = useState<MaterialStudyTarget | null>(null);
  const [showReader, setShowReader] = useState(false);
  const [companionPage, setCompanionPage] = useState<number | undefined>(undefined);
  const [includePageVision, setIncludePageVision] = useState(true);
  const [attachedImage, setAttachedImage] = useState<AttachedChatImage | null>(null);

  const [materialRev, setMaterialRev] = useState(0);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');

  const mounted = useRef(true);
  const refreshId = useRef(0);
  const chatLoadId = useRef(0);
  const quizLoadId = useRef(0);
  const streamReqRef = useRef('');
  const lastLaunchNonce = useRef<number | undefined>(undefined);

  const tutor = useCourseTutor(course.id, provider, model);
  const configured = !!provider && !!model;
  const theme =
    typeof document !== 'undefined' ? document.documentElement.dataset.theme || 'light' : 'light';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    onActiveChatChange?.(mode === 'chat' ? activeChatId : null);
  }, [mode, activeChatId, onActiveChatChange]);

  useEffect(() => {
    const off = backend.listen<ChatStreamEvent>('course-chat-stream', (event) => {
      if (!mounted.current) return;
      if (event.requestId === streamReqRef.current && event.delta) {
        setStreamingText((prev) => prev + event.delta);
      }
    });
    return () => {
      void off.then((fn) => fn());
    };
  }, []);

  const refresh = useCallback(async () => {
    const version = ++refreshId.current;
    const [nextPlan, nextProgress, nextAgenda, nextChats, nextQuizzes] = await Promise.all([
      planApi.get(course.id),
      lesson.progress(course.id),
      planApi.agenda(course.id),
      workspaceApi.chats(course.id),
      workspaceApi.quizzes(course.id),
    ]);
    if (mounted.current && version === refreshId.current) {
      setPlan(nextPlan);
      setProgress(nextProgress);
      setAgenda(nextAgenda);
      setChats(nextChats);
      setQuizzes(nextQuizzes);
    }
  }, [course.id]);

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

  useEffect(() => {
    setError('');
    void refresh().catch((e) => {
      if (mounted.current) setError(String(e));
    });
  }, [refresh, revision, reload, course.examDate, course.minutes, course.goal]);

  useEffect(() => {
    setCompanionPage(studySource?.page);
  }, [studySource?.fileId, studySource?.page]);

  useEffect(() => {
    setIncludePageVision(true);
  }, [studySource?.fileId, companionPage]);

  const openChat = useCallback(
    async (chatId: string) => {
      const version = ++chatLoadId.current;
      setMode('chat');
      setActiveChatId(chatId);
      setChatError('');
      setStreamingText('');
      setStudySource(null);
      setShowReader(false);
      setAttachedImage(null);
      try {
        const detail = await workspaceApi.chatDetail(course.id, chatId);
        if (mounted.current && version === chatLoadId.current) {
          setChatDetail(detail);
        }
      } catch (e) {
        if (mounted.current && version === chatLoadId.current) {
          setChatError(String(e));
        }
      }
    },
    [course.id],
  );

  const openQuiz = useCallback(
    async (quizId: string) => {
      const version = ++quizLoadId.current;
      setError('');
      setMode('quiz');
      try {
        const q = await workspaceApi.quizDetail(course.id, quizId);
        if (mounted.current && version === quizLoadId.current) {
          setActiveQuiz(q);
        }
      } catch (e) {
        if (mounted.current && version === quizLoadId.current) {
          setError(String(e));
        }
      }
    },
    [course.id],
  );

  const configuredRef = useRef(configured);
  configuredRef.current = configured;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const startQuizRef = useRef<(chatId?: string, concept?: string, count?: number, missedFromQuizId?: string) => Promise<void>>(
    async () => {},
  );

  useEffect(() => {
    if (!launch) return;
    if (lastLaunchNonce.current === launch.nonce) return;
    lastLaunchNonce.current = launch.nonce;
    setMode(launch.warmup ? 'hub' : launch.mode);
    setError('');
    if (launch.mode === 'chat') {
      setAttachedImage(null);
      if (launch.chatId) {
        void openChat(launch.chatId);
      } else {
        setActiveChatId(null);
        setChatDetail(null);
        setStreamingText('');
        setChatError('');
        setChatDraft('');
        setStudySource(null);
        setShowReader(false);
      }
    } else if (launch.warmup) {
      setActiveQuiz(null);
      if (!configuredRef.current) {
        settingsRef.current();
      } else {
        void startQuizRef.current(undefined, undefined, 5);
      }
    }
  }, [launch, openChat]);

  const changed = () => {
    setMaterialRev((n) => n + 1);
    setReload((n) => n + 1);
    onWorkspaceChange?.();
  };

  const afterPlanChange = (next: CoursePlan) => {
    setPlan(next);
    setReload((n) => n + 1);
    onWorkspaceChange?.();
  };

  const sendClassMessage = async (
    text: string,
    opts?: {
      chatId?: string;
      newChat?: boolean;
      concept?: string;
      source?: MaterialStudyTarget;
      skipImage?: boolean;
    },
  ) => {
    const trimmed = text.trim();
    if (!trimmed || streaming || tutor.pending) return;
    if (!provider || !model) {
      settings();
      return;
    }

    const imageToSend = opts?.skipImage ? undefined : attachedImage;
    const pdfReaderOpen = showReader && !!studySource && /\.pdf$/i.test(studySource.title);
    const pageToSend =
      opts?.source?.page ?? (pdfReaderOpen ? (companionPage ?? studySource?.page ?? 1) : undefined);
    const fileToSend = opts?.source?.fileId ?? (pdfReaderOpen ? studySource?.fileId : undefined);
    const includePageImg =
      !!fileToSend &&
      !!pageToSend &&
      (opts?.source ? /\.pdf$/i.test(opts.source.title) : includePageVision);

    const targetChatId = opts?.newChat ? undefined : (opts?.chatId ?? activeChatId ?? undefined);
    setMode('chat');
    setChatError('');
    setChatDraft('');
    if (!opts?.skipImage) setAttachedImage(null);
    setStreaming(true);
    setStreamingText('');

    if (opts?.source) {
      setStudySource(opts.source);
      setShowReader(true);
    }

    const now = Date.now();
    const optimisticUser: CourseChatMessage = {
      id: 'pending-' + crypto.randomUUID(),
      chatId: targetChatId ?? '',
      role: 'user',
      content: trimmed,
      sources: [],
      createdAt: now,
    };

    setChatDetail((prev) => {
      if (targetChatId && prev && prev.chat.id === targetChatId) {
        return { ...prev, messages: [...prev.messages, optimisticUser] };
      }
      return {
        chat: {
          id: targetChatId ?? '',
          projectId: course.id,
          title: opts?.concept || trimmed.slice(0, 60),
          concept: opts?.concept ?? null,
          createdAt: now,
          updatedAt: now,
          preview: trimmed.slice(0, 120),
          messageCount: 1,
        },
        messages: [optimisticUser],
      };
    });

    try {
      const turn = await tutor.request((params) => {
        streamReqRef.current = params.requestId;
        return workspaceApi.sendChat({
          ...params,
          chatId: targetChatId,
          message: trimmed,
          concept: opts?.concept,
          fileId: fileToSend,
          page: pageToSend,
          image: imageToSend ? { mime: imageToSend.mime, base64: imageToSend.base64 } : undefined,
          includePageImage: includePageImg,
        });
      });
      if (!mounted.current) return;
      const nextChatId = turn.chat.id;
      setActiveChatId(nextChatId);
      const freshDetail = await workspaceApi.chatDetail(course.id, nextChatId);
      if (!mounted.current) return;
      setChatDetail(freshDetail);
      void refresh();
      onChatsChange?.(course.id);
      onWorkspaceChange?.();
    } catch (e) {
      if (mounted.current) {
        setChatError(String(e));
        onChatsChange?.(course.id);
        if (targetChatId) {
          void workspaceApi
            .chatDetail(course.id, targetChatId)
            .then((d) => {
              if (mounted.current) setChatDetail(d);
            })
            .catch(() => {});
        }
      }
    } finally {
      streamReqRef.current = '';
      if (mounted.current) {
        setStreaming(false);
        setStreamingText('');
      }
    }
  };

  const startTopicChat = (concept: string) => {
    setStudySource(null);
    setShowReader(false);
    void sendClassMessage(`Help me understand ${concept}.`, {
      newChat: true,
      concept,
      skipImage: true,
    });
  };

  const startSourceChat = (source: MaterialStudyTarget) => {
    const topic = materialTopic(source);
    void sendClassMessage(`Walk me through ${topic}.`, {
      newChat: true,
      concept: topic,
      source,
      skipImage: true,
    });
  };

  const startQuiz = async (
    chatId?: string,
    concept?: string,
    count?: number,
    missedFromQuizId?: string,
  ) => {
    if (tutor.pending || streaming) return;
    if (!provider || !model) {
      settings();
      return;
    }
    setError('');
    try {
      const created = await tutor.request((params) =>
        workspaceApi.generateQuiz({
          ...params,
          chatId,
          concept,
          count,
          missedFromQuizId,
        }),
      );
      if (!mounted.current) return;
      setActiveQuiz(created);
      setMode('quiz');
      void refresh();
      onWorkspaceChange?.();
    } catch (e) {
      if (mounted.current) setError(String(e));
    }
  };
  startQuizRef.current = startQuiz;

  const stopStream = () => {
    streamReqRef.current = '';
    setStreaming(false);
    tutor.cancel();
  };

  const readyFiles = files?.filter(canStudyMaterial) ?? [];
  const lectureTutor = { request: tutor.request, pending: tutor.pending, configured };
  const blocked = tutor.pending || streaming;
  const topAgenda = agenda?.items[0] ?? null;
  const topAgendaLabel = topAgenda
    ? (plan?.nodes.find((n) => n.id === topAgenda.skillId || n.concept === topAgenda.concept)?.label ??
      progress?.concepts.find((c) => c.name === topAgenda.concept)?.label ??
      topAgenda.concept)
    : null;

  const badge = examBadge(course.examDate);
  const fileCount = files?.length ?? 0;
  const topicCount = plan?.nodes.length ?? 0;
  const hubSummaryParts: string[] = [];
  if (badge) hubSummaryParts.push(badge);
  hubSummaryParts.push(`${fileCount} ${fileCount === 1 ? 'file' : 'files'}`);
  hubSummaryParts.push(`${topicCount} ${topicCount === 1 ? 'topic' : 'topics'}`);

  const trailLabel =
    mode === 'chat'
      ? chatDetail?.chat.title || 'New chat'
      : mode === 'quiz'
        ? activeQuiz?.title || 'Practice test'
        : mode === 'roadmap'
          ? 'Roadmap'
          : mode === 'files'
            ? 'Files'
            : null;

  const companionVisible = mode === 'chat' && showReader && !!studySource;
  const companionMounted = showReader && !!studySource;
  const pdfCompanionOpen = showReader && !!studySource && /\.pdf$/i.test(studySource.title);
  const activeCompanionPage = companionPage ?? studySource?.page ?? 1;
  const activePageLabel =
    pdfCompanionOpen && includePageVision && studySource
      ? `${studySource.title} · Page ${activeCompanionPage}`
      : null;

  const toggleCompanionFile = () => {
    if (showReader && studySource) {
      setShowReader(false);
      return;
    }
    if (!studySource && readyFiles.length > 0) {
      const preferred = readyFiles.find((m) => /\.pdf$/i.test(m.file.name)) ?? readyFiles[0];
      setStudySource({ fileId: preferred.file.id, title: preferred.file.name });
    }
    if (studySource || readyFiles.length > 0) {
      setShowReader(true);
    }
  };

  return (
    <CourseReadingRoom
      consult={() => Promise.resolve()}
      needsConsult={false}
      request={tutor.request}
      configured={configured}
      pending={tutor.pending}
      settings={settings}
    >
      <header className="course-bar" data-tauri-drag-region>
        <div className="course-bar-left">
          <button type="button" className="course-bar-crumb" onClick={() => setMode('hub')}>
            {course.title}
          </button>
          {trailLabel && <span className="course-bar-trail">/ {trailLabel}</span>}
        </div>
        <div className="course-bar-tools">
          <button type="button" className="button" onClick={details}>
            <Icon name="clock" />
            {course.examDate
              ? 'Exam ' +
                new Date(course.examDate + 'T12:00:00').toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                })
              : 'Set exam date'}
          </button>
          <button
            type="button"
            className="button"
            aria-pressed={mode === 'roadmap'}
            onClick={() => setMode(mode === 'roadmap' ? 'hub' : 'roadmap')}
          >
            <Icon name="path" /> Roadmap
          </button>
          <button
            type="button"
            className="button"
            aria-pressed={mode === 'files'}
            onClick={() => setMode(mode === 'files' ? 'hub' : 'files')}
          >
            <Icon name="folder" /> Files
            {fileCount > 0 && <span className="nav-badge">{fileCount}</span>}
          </button>
          <button type="button" className="icon-button" aria-label="Class settings" onClick={details}>
            <Icon name="tune" />
          </button>
        </div>
      </header>

      <div
        className={
          'course-scroll' +
          (mode === 'chat' ? ' course-scroll-chat' : '') +
          (companionVisible ? ' course-with-reader' : '')
        }
      >
        {companionMounted && studySource && (
          <aside className="course-companion" aria-label="Lesson source" hidden={!companionVisible}>
            {readyFiles.length > 1 && (
              <select
                className="course-companion-picker"
                aria-label="Switch source file"
                value={studySource.fileId}
                onChange={(e) => {
                  const chosen = readyFiles.find((m) => m.file.id === e.target.value);
                  if (chosen) {
                    setStudySource({ fileId: chosen.file.id, title: chosen.file.name });
                    setShowReader(true);
                  }
                }}
              >
                {!readyFiles.some((m) => m.file.id === studySource.fileId) && (
                  <option value={studySource.fileId}>{studySource.title}</option>
                )}
                {readyFiles.map((m) => (
                  <option key={m.file.id} value={m.file.id}>
                    {m.file.name}
                  </option>
                ))}
              </select>
            )}
            {isTimedTranscript(studySource.title) ? (
              <CourseLectureTranscript
                projectId={course.id}
                fileId={studySource.fileId}
                name={studySource.title}
                mode="companion"
                active={companionVisible && visible}
                tutor={lectureTutor}
                onChange={changed}
                close={() => setShowReader(false)}
              />
            ) : (
              <CourseDocument
                key={studySource.fileId + ':' + (studySource.page ?? '')}
                mode="companion"
                discuss={readyFiles.some((m) => m.file.id === studySource.fileId)}
                projectId={course.id}
                fileId={studySource.fileId}
                title={studySource.title}
                initialPage={studySource.page}
                onPageChange={setCompanionPage}
                close={() => setShowReader(false)}
              />
            )}
          </aside>
        )}

        <main
          className={'course-page' + (mode === 'chat' ? ' course-chat-page' : '')}
          aria-label={course.title}
        >
          <div className="course-materials-view" hidden={mode !== 'files'}>
            <CourseMaterials
              active={mode === 'files' && visible}
              lectureTutor={lectureTutor}
              projectId={course.id}
              onChange={changed}
              importState={importState}
              openFileId={mode === 'files' ? importState?.openFileId : undefined}
              consumeOpenFile={consumeOpenFile}
              importBusy={importBusy || blocked}
              addFiles={addFiles}
              files={files}
              study={startSourceChat}
            />
          </div>

          {mode === 'files' ? null : mode === 'chat' ? (
            <CourseChat
              projectId={course.id}
              courseTitle={course.title}
              detail={chatDetail}
              draftPrompt={chatDraft}
              onDraftChange={setChatDraft}
              streamingText={streamingText}
              streaming={streaming}
              configured={configured}
              provider={provider}
              modelId={model}
              onSend={(text) => void sendClassMessage(text)}
              onStop={stopStream}
              onQuizMe={() =>
                void startQuiz(activeChatId ?? undefined, chatDetail?.chat.concept ?? undefined)
              }
              onNewChat={() => {
                if (streaming) return;
                setActiveChatId(null);
                setChatDetail(null);
                setStreamingText('');
                setChatError('');
                setChatDraft('');
                setStudySource(null);
                setShowReader(false);
                setAttachedImage(null);
              }}
              settings={settings}
              error={chatError || error || undefined}
              hasFiles={readyFiles.length > 0}
              fileOpen={companionVisible}
              onToggleFile={toggleCompanionFile}
              activePageLabel={activePageLabel}
              onClearActivePage={() => setIncludePageVision(false)}
              attachedImage={attachedImage}
              onAttachImage={setAttachedImage}
            />
          ) : mode === 'quiz' ? (
            activeQuiz ? (
              <CoursePracticeTest
                course={course}
                quiz={activeQuiz}
                tutor={tutor.request}
                configured={configured}
                pending={blocked}
                onUpdate={(updated) => {
                  setActiveQuiz(updated);
                  void refresh();
                  onWorkspaceChange?.();
                }}
                onBack={() => setMode('hub')}
                onAskQuestion={(index, prompt, answer, feedback) => {
                  const parts = [
                    `Help me understand question #${index} from "${activeQuiz.title}":`,
                    prompt,
                    answer ? `My answer: ${answer}` : '',
                    feedback ? `Feedback: ${feedback}` : '',
                  ].filter(Boolean);
                  void sendClassMessage(parts.join('\n\n'), {
                    chatId: activeQuiz.chatId ?? activeChatId ?? undefined,
                    concept: activeQuiz.concept ?? undefined,
                    skipImage: true,
                  });
                }}
                onNewTest={() =>
                  void startQuiz(activeChatId ?? undefined, activeQuiz.concept ?? undefined)
                }
                onRetestMissed={() =>
                  void startQuiz(
                    activeQuiz.chatId ?? undefined,
                    activeQuiz.concept ?? undefined,
                    undefined,
                    activeQuiz.id,
                  )
                }
                onNewExam={(n) =>
                  void startQuiz(activeChatId ?? undefined, activeQuiz.concept ?? undefined, n)
                }
                settings={settings}
              />
            ) : (
              <p className="course-note" role="status">
                Loading practice test…
              </p>
            )
          ) : mode === 'roadmap' ? (
            plan ? (
              <CourseStudyPlan
                course={course}
                plan={plan}
                agenda={agenda}
                progress={progress}
                onProgressChange={(p) => {
                  setProgress(p);
                  void refresh().catch((e) => setError(String(e)));
                  onWorkspaceChange?.();
                }}
                tutor={tutor.request}
                hasSyllabus={!!files?.some((m) => m.role === 'syllabus' && canStudyMaterial(m))}
                pending={blocked}
                configured={configured}
                change={afterPlanChange}
                study={(concept) => startTopicChat(concept)}
                quiz={(concept) => void startQuiz(undefined, concept)}
                materials={() => setMode('files')}
                details={details}
                settings={settings}
              />
            ) : (
              !error && <p role="status">Building your roadmap…</p>
            )
          ) : (
            <section className="class-hub" aria-label={course.title + ' hub'}>
              <div className="class-hub-header">
                <h1>{course.title}</h1>
                <p className="class-hub-meta">
                  {fileCount === 0 && topicCount === 0
                    ? 'Add files or ask Melly anything to get started.'
                    : hubSummaryParts.join(' · ')}
                </p>
              </div>

              <form
                className="composer class-hub-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!configured) {
                    settings();
                    return;
                  }
                  const text = hubPrompt.trim();
                  if (!text || blocked) return;
                  setHubPrompt('');
                  void sendClassMessage(text, { newChat: true, skipImage: true });
                }}
              >
                <label htmlFor="class-hub-prompt" className="course-sr">
                  Ask anything in {course.title}
                </label>
                <textarea
                  id="class-hub-prompt"
                  rows={2}
                  maxLength={4000}
                  placeholder={`Ask anything in ${course.title}…`}
                  value={hubPrompt}
                  onChange={(e) => setHubPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      if (!configured) {
                        settings();
                        return;
                      }
                      const text = hubPrompt.trim();
                      if (text && !blocked) {
                        setHubPrompt('');
                        void sendClassMessage(text, { newChat: true, skipImage: true });
                      }
                    }
                  }}
                />
                <div className="composer-controls">
                  <button
                    type="button"
                    className="round-control learning-sources-trigger"
                    disabled={importBusy || blocked}
                    onClick={addFiles}
                  >
                    <Icon name="plus" /> Add files…
                  </button>
                  <button
                    type="button"
                    className="course-tutor-pill"
                    onClick={settings}
                    title={
                      provider
                        ? providerName(provider) + (model ? ' · ' + model : '')
                        : 'Choose a study tutor in Settings'
                    }
                    aria-label="Choose study tutor"
                  >
                    {provider && <ProviderIcon id={provider.id} theme={theme} small />}
                    <span>{provider ? providerName(provider) : 'Choose tutor'}</span>
                    <Icon name="down" />
                  </button>
                  <button
                    type="submit"
                    className="round-control send"
                    disabled={!configured || !hubPrompt.trim() || blocked}
                    title="Ask Melly"
                    aria-label="Send message"
                  >
                    <Icon name="up" />
                  </button>
                </div>
              </form>

              {topAgenda && topAgendaLabel && (
                <section className="class-up-next" aria-label="Up next">
                  <div className="class-up-next-copy">
                    <span className="course-section-label">Up next</span>
                    <strong>{topAgendaLabel}</strong>
                    <small>{topAgenda.reason}</small>
                  </div>
                  <div className="class-up-next-actions">
                    <button
                      type="button"
                      className="button primary"
                      disabled={blocked}
                      onClick={() => startTopicChat(topAgenda.concept)}
                    >
                      Study in chat
                    </button>
                    <button
                      type="button"
                      className="button"
                      disabled={blocked}
                      onClick={() => void startQuiz(undefined, topAgenda.concept)}
                    >
                      Take a quiz
                    </button>
                  </div>
                </section>
              )}

              <div className="class-thread-sections">
                <section className="class-thread-section" aria-label="Chats">
                  <div className="class-thread-header">
                    <h2>Chats</h2>
                    <button
                      type="button"
                      className="button quiet"
                      onClick={() => {
                        setActiveChatId(null);
                        setChatDetail(null);
                        setChatError('');
                        setStreamingText('');
                        setChatDraft('');
                        setStudySource(null);
                        setShowReader(false);
                        setMode('chat');
                      }}
                    >
                      <Icon name="plus" /> New chat
                    </button>
                  </div>
                  {chats.length > 0 ? (
                    <ul className="class-thread-list">
                      {chats.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="class-thread-row"
                            onClick={() => void openChat(c.id)}
                          >
                            <Icon name="message" />
                            <span className="class-thread-title">{c.title}</span>
                            {c.concept && <span className="class-thread-tag">{c.concept}</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="course-note">No chats yet — ask a question above to start one.</p>
                  )}
                </section>

                <section className="class-thread-section" aria-label="Practice tests">
                  <div className="class-thread-header">
                    <h2>Practice tests</h2>
                    <div className="class-thread-header-actions">
                      <button
                        type="button"
                        className="button quiet"
                        disabled={blocked}
                        onClick={() => void startQuiz(undefined, topAgenda?.concept, 5)}
                      >
                        <Icon name="plus" /> New quiz (5)
                      </button>
                      <button
                        type="button"
                        className="button quiet"
                        disabled={blocked}
                        onClick={() => void startQuiz(undefined, undefined, 10)}
                      >
                        Practice exam (10)
                      </button>
                    </div>
                  </div>
                  {quizzes.length > 0 ? (
                    <ul className="class-thread-list">
                      {quizzes.map((q) => (
                        <li key={q.id}>
                          <button
                            type="button"
                            className="class-thread-row"
                            onClick={() => void openQuiz(q.id)}
                          >
                            <Icon name="check" />
                            <span className="class-thread-title">{q.title}</span>
                            <span className="class-thread-tag">
                              {q.correctCount !== null
                                ? `${q.correctCount}/${q.questionCount}`
                                : `${q.questionCount} ${q.questionCount === 1 ? 'question' : 'questions'}`}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="course-note">No practice tests yet.</p>
                  )}
                </section>
              </div>
            </section>
          )}

          {tutor.pending && mode !== 'chat' && (
            <div className="course-pending" role="status">
              Waiting for {provider?.name}…{' '}
              <button type="button" className="button" onClick={tutor.cancel}>
                Cancel
              </button>
            </div>
          )}
          {filesError && (
            <p className="course-error" role="alert">
              {filesError}{' '}
              <button type="button" className="button" onClick={() => setMaterialRev((n) => n + 1)}>
                Reload files
              </button>
            </p>
          )}
          {error && mode !== 'chat' && (
            <p className="course-error" role="alert">
              {error}{' '}
              <button
                type="button"
                className="button"
                onClick={() => {
                  setError('');
                  setReload((n) => n + 1);
                }}
              >
                Reload class
              </button>
            </p>
          )}
        </main>
      </div>
      {tutor.dialog}
    </CourseReadingRoom>
  );
}
