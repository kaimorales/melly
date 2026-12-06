// Browser-only synthetic lessons. Desktop calls always go to the native controller.
import type { Course } from './course-api';
import type { LessonView } from './course-lesson-api';
import type { StudySource } from './study-types';
import type { Evidence } from './knowledge-api';
import { courseMaterialsPreview } from './course-materials-preview';
import type { CourseMaterial, OutlineItem } from './course-materials-api';
import { previewPlan } from './course-plan-preview';
import type { CourseProgress } from './course-lesson-api';
import type {
  ActivityDay,
  ClassSummary,
  CourseChatDetail,
  CourseChatMessage,
  CourseChatTurn,
  CourseOverview,
  CourseQuizSummary,
  CourseQuizView,
  QuizAnswerInput,
  QuizQuestionView,
} from './course-workspace-api';
const courses: Course[] = [];
interface Fixture {
  v: LessonView;
  evidence: Evidence[];
  sources: StudySource[];
  replies: { question: string; text: string; sources: StudySource[] }[];
}
const lessons = new Map<string, Map<string, Fixture>>();
const lastSelected = new Map<string, string>();
const questions = {
  diagnostic: 'If the forces on a cart balance, what happens to its velocity?',
  practice: 'A 2 kg cart has a net force of 6 N. What is its acceleration in m/s²?',
  transfer: 'A 5 kg sled accelerates at 2 m/s². What net force acts on it in newtons?',
  review: 'A 4 kg cart has a net force of 8 N. What is its acceleration in m/s²?',
};
const solutions = {
  diagnostic: 'Its velocity stays constant because the net force and acceleration are zero.',
  practice: 'The acceleration is 3 m/s².',
  transfer: 'The net force is 10 N.',
  review: 'The acceleration is 2 m/s².',
};
const srcNames = [
  'course_choose_materials',
  'course_guidance',
  'course_materials',
  'course_import_materials',
  'course_material_role',
  'course_remove_material',
  'course_open_source',
  'course_open_original',
  'course_outline',
  'course_set_outline',
];
const copy = <T>(v: T): T => structuredClone(v);
export function coursePreview(command: string, a: Record<string, unknown>): unknown {
  if (command === 'course_import_pending') return null;
  if (srcNames.includes(command)) return courseMaterialsPreview(command, a);
  const id = String(a.projectId ?? a.courseId ?? '');
  let group = lessons.get(id);
  if (!group) {
    group = new Map();
    lessons.set(id, group);
  }
  const outline = () => courseMaterialsPreview('course_outline', { projectId: id }) as OutlineItem[];
  if (
    [
      'course_study_plan',
      'course_exam_agenda',
      'course_plan_tutor',
      'course_apply_plan',
      'course_undo_plan',
    ].includes(command)
  ) {
    const course = courses.find((c) => c.id === id);
    if (!course) throw new Error('Choose a course.');
    return previewPlan(
      command,
      a,
      course,
      () => coursePreview('course_progress', { projectId: id }) as CourseProgress,
    );
  }
  if (command === 'courses') return copy(courses);
  if (command === 'save_course') {
    const c = a.item as Course;
    const i = courses.findIndex((o) => o.id === c.id);
    if (i >= 0) courses.splice(i, 1);
    courses.unshift(copy(c));
    return copy(c);
  }
  if (command === 'open_course') {
    const i = courses.findIndex((c) => c.id === id);
    if (i >= 0) courses.unshift(...courses.splice(i, 1));
    return;
  }
  if (command === 'course_lesson') {
    const scope = a.scope as LessonView['sourceScope'];
    const saved = scope
      ? [...group.values()].find(
          ({ v }) => v.sourceScope?.fileId === scope.fileId && v.sourceScope?.page === scope.page,
        )
      : group.get(String(a.concept));
    if (saved && a.remember) lastSelected.set(id, saved.v.concept);
    return copy(saved?.v ?? null);
  }
  if (command === 'course_cancel_tutor') return;
  if (command === 'course_progress') {
    const names = [...new Set([...outline().map((i) => i.name), ...group.keys()])];
    const concepts = names.map((name) => {
      const l = group.get(name);
      const demonstrated =
        l?.v.stage === 'complete' &&
        l.evidence.some(
          (e) =>
            e.variant.startsWith('course:transfer:') &&
            e.outcome === 'correct' &&
            !e.usedHint &&
            !e.challenge,
        );
      return {
        name,
        demonstrated: !!demonstrated,
        mastered: false,
        state:
          l?.v.dueAt && l.v.dueAt <= Date.now()
            ? 'review-due'
            : demonstrated
              ? 'demonstrated'
              : l
                ? 'learning'
                : 'upcoming',
        attempts: l?.evidence.length || 0,
        dueAt: l?.v.dueAt ?? null,
        sessionId: l?.v.id ?? null,
      };
    });
    return {
      concepts,
      nextConcept:
        concepts.find((c) => c.state === 'review-due')?.name ||
        concepts.find((c) => c.name === lastSelected.get(id) && c.sessionId && c.dueAt === null)?.name ||
        concepts.find((c) => c.sessionId && group.get(c.name)?.v.stage !== 'complete')?.name ||
        concepts.find((c) => c.state === 'upcoming')?.name ||
        names[0] ||
        null,
      dueCount: concepts.filter((c) => c.state === 'review-due').length,
    };
  }
  if (command === 'course_suggest_outline')
    return outline().length
      ? outline()
      : [{ name: courses.find((c) => c.id === id)?.title || 'Sample topic', sourceId: null }];
  if (command === 'knowledge_detail' || command === 'knowledge_evidence') {
    const evidence = group.get(String(a.name))?.evidence || [];
    const start = a.before ? evidence.findIndex((e) => e.id === a.before) + 1 : 0;
    if (a.before && start === 0) throw new Error('Earlier attempts unavailable in this concept.');
    const items = copy(evidence.slice(start, start + 30));
    const next = start + 30 < evidence.length ? items[items.length - 1].id : null;
    return command === 'knowledge_detail' ? { evidence: items, nextEvidence: next } : { items, next };
  }
  if (command === 'course_flag_feedback') {
    const reason = String(a.reason ?? '').trim();
    if (!reason || new TextEncoder().encode(reason).length > 600) throw new Error('Enter a short reason.');
    for (const fixture of group.values()) {
      const e = fixture.evidence.find(
        (item) => item.id === a.attemptId && item.variant.startsWith('course:'),
      );
      if (!e || (e.outcome === 'ungraded' && !e.proposal)) continue;
      if (e.challenge === reason) return;
      if (e.challenge) throw new Error('A reason was already recorded for this assessment.');
      e.challenge = reason;
      if (fixture.v.stage === 'complete') fixture.v.dueAt = Date.now();
      if (fixture.v.exerciseId === e.id) {
        fixture.v.verdict = 'uncertain';
        fixture.v.feedback = 'Needs checking · ' + reason;
      }
      return;
    }
    throw new Error('No graded course response was found.');
  }
  if (command === 'course_ask_source') {
    const { fileId, page, selection } = a.input as import('./course-tutor-api').ReadingQuestion;
    const source = courseMaterialsPreview('course_open_source', {
      projectId: id,
      sourceId: 'file:' + fileId,
      source: selection,
    }) as StudySource;
    if (source.id !== fileId || (page && source.locator !== 'page:' + page))
      throw new Error('Choose a readable passage on this page.');
    return {
      text:
        'The sample passage reads “' +
        source.quote +
        '” Open the Mac app to discuss it with your selected tutor.',
      sources: [source],
    };
  }
  if (command === 'course_generate_lesson') {
    let concept = String(a.concept);
    let ref =
      outline().find((o) => o.name === concept)?.sourceId ?? outline().find((o) => o.sourceId)?.sourceId;
    if (typeof a.fileId === 'string') ref = 'file:' + a.fileId;
    const sources = ref
      ? [courseMaterialsPreview('course_open_source', { projectId: id, sourceId: ref }) as StudySource]
      : [];
    if (a.page != null && (!a.fileId || sources[0]?.locator !== 'page:' + a.page))
      throw new Error('This page has no indexed text for a lesson.');
    if (a.fileId) {
      const title = concept;
      for (let n = 2; group.has(concept); n++) {
        if (
          group.get(concept)!.v.sourceScope?.fileId === a.fileId &&
          group.get(concept)!.v.sourceScope?.page === a.page
        )
          return copy(group.get(concept)!.v);
        concept = title + ' (' + n + ')';
      }
    } else if (group.has(concept)) return copy(group.get(concept)!.v);
    const v: LessonView = {
      sourceScope:
        typeof a.fileId === 'string' ? { fileId: a.fileId, page: a.page as number | undefined } : undefined,
      id: crypto.randomUUID(),
      concept,
      stage: 'diagnostic',
      exerciseId: crypto.randomUUID(),
      question: questions.diagnostic,
      explanation: null,
      workedExample: null,
      hint: null,
      solution: null,
      firstAnswer: null,
      revision: null,
      assisted: false,
      feedback: null,
      verdict: null,
      needsGrade: false,
      needsFreshReview: false,
      sources: [],
      dueAt: null,
      providerId: 'mock',
      modelId: 'melly-demo',
      followups: [],
    };
    group.set(concept, { v, evidence: [], sources, replies: [] });
    lastSelected.set(id, concept);
    return copy(v);
  }
  const l = [...group.values()].find((x) => x.v.id === a.sessionId);
  if (!l) throw new Error('Lesson unavailable in this course.');
  const v = l.v;
  if (command === 'course_followup') {
    const reply = {
      question: String(a.question),
      text: 'In this synthetic example, acceleration depends on the sum of the forces and the mass.',
      sources: l.sources,
    };
    l.replies.push(reply);
    v.followups = copy(l.replies);
    return copy(reply);
  }
  if (command === 'course_grade_answer') {
    v.verdict = 'uncertain';
    v.feedback =
      'Compare your explanation with the worked example. This preview cannot grade open responses.';
    v.needsGrade = false;
    const original = l.evidence.find((item) => item.id === v.exerciseId);
    if (original) original.proposal = { outcome: 'ungraded', reason: v.feedback };
    return copy(v);
  }
  if (command !== 'course_lesson_action' && command !== 'course_new_review')
    throw new Error('Unknown preview lesson command.');
  const action = a.action;
  const q =
    v.stage === 'diagnostic' || v.stage === 'practice' || v.stage === 'transfer' || v.stage === 'review'
      ? v.stage
      : null;
  if (
    q &&
    (action === 'answer' ||
      ((action === 'hint' || action === 'reveal' || action === 'example') && a.answer)) &&
    v.firstAnswer === null
  ) {
    v.firstAnswer = String(a.answer);
    const answer = v.firstAnswer.trim(),
      correct = q === 'practice' ? '3' : q === 'transfer' ? '10' : q === 'review' ? '2' : null;
    v.needsGrade = !correct;
    v.verdict = correct ? (answer === correct ? 'correct' : 'incorrect') : null;
    v.feedback = correct
      ? answer === correct
        ? 'Your value matches the force–mass relationship.'
        : 'Check which quantity the question asks for.'
      : null;
    l.evidence.unshift({
      id: v.exerciseId,
      concept: v.concept,
      question: v.question!,
      firstAnswer: v.firstAnswer,
      usedHint: v.assisted,
      criterion: 'Explain or apply the force–mass relationship.',
      at: Date.now(),
      outcome: v.verdict === 'correct' ? 'correct' : v.verdict === 'incorrect' ? 'incorrect' : 'ungraded',
      variant: 'course:' + q + ':' + v.exerciseId,
      basis: correct ? 'worked' : 'tutor',
      reason: v.feedback || 'Awaiting feedback',
      source: l.sources[0] ?? null,
      revision: null,
      correction: null,
      proposal: null,
    });
    v.sources = l.sources;
  }
  if (action === 'consult' && q && v.firstAnswer === null) v.assisted = true;
  if (action === 'reveal' && v.firstAnswer === null)
    throw new Error('Try the question before opening its worked answer.');
  if (action === 'hint' || action === 'reveal') {
    v.assisted = true;
    if (action === 'hint') v.hint = 'Identify the net force and how it relates to acceleration.';
    else if (q) v.solution = solutions[q];
  }
  if (action === 'example') {
    v.assisted = true;
    v.exampleHelp =
      'For another example, a 2 kg cart pushed with 10 N accelerates at 5 m/s². Divide the net force by the mass.';
  }
  if (action === 'revise') {
    const attempt = l.evidence.find((item) => item.id === v.exerciseId);
    if (!attempt) throw new Error('Save your first answer before revising it.');
    attempt.revision = String(a.answer);
    v.revision = attempt.revision;
  }
  if (action === 'skip') {
    if (v.stage !== 'diagnostic') throw new Error('Only the starting question can be skipped.');
    if (v.firstAnswer !== null) throw new Error('You already answered this question.');
  }
  if (action === 'continue' || action === 'skip' || action === 'review' || command === 'course_new_review') {
    const next =
      action === 'review' || command === 'course_new_review'
        ? 'review'
        : v.stage === 'diagnostic'
          ? 'teach'
          : v.stage === 'teach'
            ? 'practice'
            : v.stage === 'practice'
              ? 'transfer'
              : 'complete';
    Object.assign(v, {
      stage: next,
      exerciseId: crypto.randomUUID(),
      question: next in questions ? questions[next as keyof typeof questions] : null,
      firstAnswer: null,
      feedback: null,
      verdict: null,
      hint: null,
      exampleHelp: null,
      solution: null,
      revision: null,
      needsGrade: false,
      assisted: false,
      sources: next === 'teach' ? l.sources : [],
      explanation:
        next === 'teach'
          ? 'A net force changes velocity. For the same force, a larger mass changes velocity more slowly.'
          : null,
      workedExample:
        next === 'teach'
          ? 'A 2 kg cart pulled by a net force of 4 N accelerates at 2 m/s², because a = F / m.'
          : null,
    });
    if (command === 'course_new_review') v.examPractice = !!a.examPractice;
    if (next === 'complete' && !v.examPractice) v.dueAt = Date.now() + 86400000;
  }
  return copy(v);
}
export function hasPreviewCourse(id: string) {
  return courses.some((c) => c.id === id);
}

const workspaceChats = new Map<string, CourseChatDetail[]>();
const workspaceQuizzes = new Map<string, CourseQuizView[]>();
const previewQuizSolutions = new Map<string, string>();
const workspaceActivity = new Map<string, number>();

interface PreviewQuizTemplate {
  prompt: string;
  kind: 'mc' | 'short-answer' | 'calculation';
  choices?: string[];
  correctChoice?: number;
  solution: string;
}

function buildPreviewQuestionPool(topicLabel: string): PreviewQuizTemplate[] {
  return [
    {
      kind: 'mc',
      prompt: `Which statement best captures the core relationship in **${topicLabel}**?`,
      choices: [
        'Changing one key variable produces a predictable, proportional or inverse response in the outcome.',
        'The outcome stays fixed regardless of how the governing quantities change.',
        'Only initial labels matter; units and assumptions never affect the result.',
        'Opposite contributions always double the net effect.',
      ],
      correctChoice: 0,
      solution:
        'Option A is correct: the governing relationship connects the key variables predictably when units and assumptions are tracked carefully.',
    },
    {
      kind: 'short-answer',
      prompt: `Explain the main idea behind **${topicLabel}** in your own words and note when it applies.`,
      solution:
        'State the core principle clearly, name the conditions under which it holds, and connect each term to what happens physically or conceptually.',
    },
    {
      kind: 'mc',
      prompt: `A $2\\,\\text{kg}$ cart has a net force of $6\\,\\text{N}$ acting on it. What is its acceleration?`,
      choices: ['$1.5\\,\\text{m/s}^2$', '$3\\,\\text{m/s}^2$', '$8\\,\\text{m/s}^2$', '$12\\,\\text{m/s}^2$'],
      correctChoice: 1,
      solution: 'Option B is correct: using $a = F / m = 6 / 2 = 3\\,\\text{m/s}^2$.',
    },
    {
      kind: 'calculation',
      prompt: `A $2\\,\\text{kg}$ cart has a net force of $6\\,\\text{N}$ acting on it. What is its acceleration in $\\text{m/s}^2$, and how would doubling the mass change it?`,
      solution:
        'Using $a = F / m$, the acceleration is $6 / 2 = 3\\,\\text{m/s}^2$. Doubling the mass to $4\\,\\text{kg}$ halves the acceleration to $1.5\\,\\text{m/s}^2$.',
    },
    {
      kind: 'mc',
      prompt: `When checking an answer in **${topicLabel}**, which sanity check is most reliable?`,
      choices: [
        'Drop units during intermediate steps to keep arithmetic shorter.',
        'Assume the largest number in the prompt is always the final answer.',
        'Check units, sign, and how the answer behaves when a variable becomes very large or zero.',
        'Round every intermediate number to one significant figure before substituting.',
      ],
      correctChoice: 2,
      solution:
        'Option C is correct: checking units, sign, and limiting behavior quickly catches setup and algebra errors.',
    },
    {
      kind: 'mc',
      prompt: `If the net force on an object doubles while its mass stays constant, what happens to its acceleration?`,
      choices: [
        'It halves.',
        'It stays the same.',
        'It doubles.',
        'It drops to zero.',
      ],
      correctChoice: 2,
      solution: 'Option C is correct: since $a = F / m$, acceleration is directly proportional to net force.',
    },
    {
      kind: 'short-answer',
      prompt: `Describe one common mistake students make with **${topicLabel}** and how to check for it.`,
      solution:
        'A common mistake is confusing a single quantity with the net or combined effect, or forgetting units. Check whether the sign and magnitude make sense at extreme values.',
    },
    {
      kind: 'mc',
      prompt: `Two equal and opposite forces act along the same line on a stationary block. What is the resulting acceleration?`,
      choices: [
        '$0\\,\\text{m/s}^2$, because the net force is zero.',
        'Twice the acceleration of a single force.',
        'Equal to the mass divided by either force.',
        'Undefined unless the block is already moving.',
      ],
      correctChoice: 0,
      solution: 'Option A is correct: equal and opposite forces cancel, giving zero net force and zero acceleration.',
    },
    {
      kind: 'calculation',
      prompt: `A $5\\,\\text{kg}$ sled accelerates at $2\\,\\text{m/s}^2$. What net force acts on it, and what acceleration would the same force produce on a $10\\,\\text{kg}$ sled?`,
      solution:
        'The net force is $F = m a = 5 \\times 2 = 10\\,\\text{N}$. On a $10\\,\\text{kg}$ sled, $a = 10 / 10 = 1\\,\\text{m/s}^2$.',
    },
    {
      kind: 'mc',
      prompt: `Which habit best prepares you to apply **${topicLabel}** on unfamiliar exam problems?`,
      choices: [
        'Memorizing one worked number without noting the assumptions.',
        'Identifying what is given, what is unknown, and which principle links them before calculating.',
        'Skipping diagrams whenever numbers are provided.',
        'Treating every problem as independent of prior definitions.',
      ],
      correctChoice: 1,
      solution:
        'Option B is correct: mapping givens, unknowns, and governing principles transfers reliably to new contexts.',
    },
  ];
}

function localDateKey(ms: number, timezoneOffset?: number): string {
  const adjusted =
    typeof timezoneOffset === 'number' && Number.isFinite(timezoneOffset)
      ? new Date(ms - timezoneOffset * 60000)
      : new Date(ms);
  const year =
    typeof timezoneOffset === 'number' && Number.isFinite(timezoneOffset)
      ? adjusted.getUTCFullYear()
      : adjusted.getFullYear();
  const month =
    typeof timezoneOffset === 'number' && Number.isFinite(timezoneOffset)
      ? adjusted.getUTCMonth() + 1
      : adjusted.getMonth() + 1;
  const day =
    typeof timezoneOffset === 'number' && Number.isFinite(timezoneOffset)
      ? adjusted.getUTCDate()
      : adjusted.getDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function recordWorkspaceActivity() {
  const key = localDateKey(Date.now());
  workspaceActivity.set(key, (workspaceActivity.get(key) ?? 0) + 1);
}

function previewDaysUntilExam(examDate: string | null, timezoneOffset?: number): number | null {
  if (!examDate) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(examDate.trim());
  if (!match) return null;
  const todayParts = localDateKey(Date.now(), timezoneOffset).split('-').map(Number);
  const todayUtc = Date.UTC(todayParts[0], todayParts[1] - 1, todayParts[2]);
  const targetUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.round((targetUtc - todayUtc) / 86400000);
}

function previewWorkspaceSources(courseId: string, fileId?: string): StudySource[] {
  const outline = courseMaterialsPreview('course_outline', { projectId: courseId }) as OutlineItem[];
  const ref = fileId ? `file:${fileId}` : outline.find((item) => item.sourceId)?.sourceId;
  if (!ref) return [];
  try {
    return [
      courseMaterialsPreview('course_open_source', {
        projectId: courseId,
        sourceId: ref,
      }) as StudySource,
    ];
  } catch {
    return [];
  }
}

export function courseWorkspacePreview(
  command: string,
  args: Record<string, unknown>,
  emit?: (event: string, payload: unknown) => void,
): unknown {
  const courseId = String(args.courseId ?? args.projectId ?? '');
  const now = Date.now();

  if (command === 'course_overview') {
    const timezoneOffset =
      typeof args.timezoneOffset === 'number' ? args.timezoneOffset : new Date().getTimezoneOffset();
    const counts = new Map(workspaceActivity);
    for (const group of lessons.values()) {
      for (const fixture of group.values()) {
        for (const item of fixture.evidence) {
          const key = localDateKey(item.at, timezoneOffset);
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
    }
    const activity: ActivityDay[] = [];
    for (let offset = 83; offset >= 0; offset--) {
      const date = localDateKey(now - offset * 86400000, timezoneOffset);
      activity.push({ date, count: counts.get(date) ?? 0 });
    }
    const activeDays = activity.filter((day) => day.count > 0).length;
    let streakDays = 0;
    for (let i = activity.length - 1; i >= 0; i--) {
      if (activity[i].count > 0) streakDays++;
      else if (i < activity.length - 1) break;
    }
    const classes: ClassSummary[] = courses.map((course) => {
      const progress = coursePreview('course_progress', { projectId: course.id }) as CourseProgress;
      const materials = courseMaterialsPreview('course_materials', {
        projectId: course.id,
      }) as CourseMaterial[];
      const chats = workspaceChats.get(course.id) ?? [];
      const quizzes = workspaceQuizzes.get(course.id) ?? [];
      const nextConcept = progress.nextConcept;
      const nextTopicLabel =
        progress.concepts.find((c) => c.name === nextConcept)?.label ?? nextConcept ?? null;
      return {
        course: copy(course),
        totalTopics: progress.concepts.length,
        masteredTopics: progress.concepts.filter((c) => c.mastered || c.state === 'retained').length,
        practicedTopics: progress.concepts.filter((c) => c.demonstrated || c.attempts > 0).length,
        dueCount: progress.dueCount,
        daysUntilExam: previewDaysUntilExam(course.examDate, timezoneOffset),
        nextTopicConcept: nextConcept,
        nextTopicLabel,
        fileCount: materials.length,
        chatCount: chats.length,
        quizCount: quizzes.length,
      };
    });
    return copy<CourseOverview>({ activity, activeDays, streakDays, classes });
  }

  if (command === 'course_chats') {
    const list = (workspaceChats.get(courseId) ?? [])
      .map((entry) => entry.chat)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return copy(list);
  }

  if (command === 'course_chat_detail') {
    const detail = (workspaceChats.get(courseId) ?? []).find((entry) => entry.chat.id === args.chatId);
    if (!detail) throw new Error('Chat not found.');
    return copy(detail);
  }

  if (command === 'course_rename_chat') {
    const title = String(args.title ?? '').trim();
    if (!title) throw new Error('Enter a chat title.');
    const detail = (workspaceChats.get(courseId) ?? []).find((entry) => entry.chat.id === args.chatId);
    if (!detail) throw new Error('Chat not found.');
    detail.chat.title = title;
    detail.chat.updatedAt = now;
    return copy(detail.chat);
  }

  if (command === 'course_delete_chat') {
    const list = workspaceChats.get(courseId);
    if (list) {
      const idx = list.findIndex((entry) => entry.chat.id === args.chatId);
      if (idx >= 0) list.splice(idx, 1);
    }
    return;
  }

  if (command === 'course_send_chat') {
    const rawMessage = String(args.message ?? '').trim();
    const hasImage = Boolean(args.image || args.includePageImage);
    if (!rawMessage && !hasImage) throw new Error('Write a message first.');
    const message =
      rawMessage || (args.includePageImage ? 'Help me with this page.' : 'Help me with this image.');
    let list = workspaceChats.get(courseId);
    if (!list) {
      list = [];
      workspaceChats.set(courseId, list);
    }
    const concept = typeof args.concept === 'string' && args.concept.trim() ? args.concept.trim() : null;
    let detail = args.chatId ? list.find((entry) => entry.chat.id === args.chatId) : undefined;
    if (args.chatId && !detail) throw new Error('Chat not found.');
    if (!detail) {
      detail = {
        chat: {
          id: crypto.randomUUID(),
          projectId: courseId,
          title: concept || message.slice(0, 48),
          concept,
          createdAt: now,
          updatedAt: now,
          preview: '',
          messageCount: 0,
        },
        messages: [],
      };
      list.unshift(detail);
    }
    const sources = previewWorkspaceSources(
      courseId,
      typeof args.fileId === 'string' ? args.fileId : undefined,
    );
    const course = courses.find((c) => c.id === courseId);
    const topicLabel = concept || detail.chat.concept || course?.title || 'this topic';
    const userMessage: CourseChatMessage = {
      id: crypto.randomUUID(),
      chatId: detail.chat.id,
      role: 'user',
      content: message,
      sources: [],
      createdAt: now,
    };
    const replyText =
      `In this synthetic preview for **${topicLabel}**, break the problem into what is given, which relationship connects the quantities, and what units or assumptions apply.` +
      (hasImage ? ' Your attached image context was included with this turn.' : '') +
      (sources[0] ? ` Refer to your source excerpt from ${sources[0].title} for context.` : '') +
      `\n\nConnect a tutor in Settings inside the Mac app for live responses.`;
    const route = args.route as { requestId?: string } | undefined;
    if (emit && route?.requestId) {
      emit('course-chat-stream', {
        requestId: route.requestId,
        chatId: detail.chat.id,
        delta: replyText,
      });
    }
    const assistantMessage: CourseChatMessage = {
      id: crypto.randomUUID(),
      chatId: detail.chat.id,
      role: 'assistant',
      content: replyText,
      sources,
      createdAt: now + 1,
    };
    detail.messages.push(userMessage, assistantMessage);
    detail.chat.updatedAt = now + 1;
    detail.chat.preview = replyText.slice(0, 120);
    detail.chat.messageCount = detail.messages.length;
    recordWorkspaceActivity();
    return copy<CourseChatTurn>({
      chat: detail.chat,
      userMessage,
      assistantMessage,
    });
  }

  if (command === 'course_quizzes') {
    const summaries: CourseQuizSummary[] = (workspaceQuizzes.get(courseId) ?? [])
      .map((quiz) => ({
        id: quiz.id,
        projectId: quiz.projectId,
        chatId: quiz.chatId,
        concept: quiz.concept,
        title: quiz.title,
        questionCount: quiz.questions.length,
        correctCount: quiz.gradedAt
          ? quiz.questions.filter((q) => q.verdict === 'correct').length
          : null,
        createdAt: quiz.createdAt,
        gradedAt: quiz.gradedAt,
      }))
      .sort((a, b) => b.createdAt - a.createdAt);
    return copy(summaries);
  }

  if (command === 'course_quiz_detail') {
    const quiz = (workspaceQuizzes.get(courseId) ?? []).find((item) => item.id === args.quizId);
    if (!quiz) throw new Error('Practice test not found.');
    return copy(quiz);
  }

  if (command === 'course_quiz_save_draft') {
    const quiz = (workspaceQuizzes.get(courseId) ?? []).find((item) => item.id === args.quizId);
    if (!quiz || quiz.gradedAt) return;
    const answers = Array.isArray(args.answers) ? (args.answers as QuizAnswerInput[]) : [];
    const byId = new Map(answers.map((entry) => [entry.questionId, entry.answer]));
    for (const q of quiz.questions) {
      if (byId.has(q.id)) q.answer = String(byId.get(q.id) ?? '');
    }
    return;
  }

  if (command === 'course_quiz_hint') {
    const quiz = (workspaceQuizzes.get(courseId) ?? []).find((item) => item.id === args.quizId);
    if (!quiz) throw new Error('Practice test not found.');
    const question = quiz.questions.find((q) => q.id === args.questionId);
    if (!question) throw new Error('Question not found.');
    question.usedHint = true;
    if (!question.hint) {
      question.hint =
        'Start by stating the core principle in one sentence, then show how a change in one variable affects the outcome.';
    }
    return copy(quiz);
  }

  if (command === 'course_generate_quiz') {
    let list = workspaceQuizzes.get(courseId);
    if (!list) {
      list = [];
      workspaceQuizzes.set(courseId, list);
    }
    const course = courses.find((c) => c.id === courseId);
    const concept = typeof args.concept === 'string' && args.concept.trim() ? args.concept.trim() : null;
    const topicLabel = concept || course?.title || 'Core concepts';
    const rawCount =
      typeof args.count === 'number' && Number.isFinite(args.count) ? Math.round(args.count) : 5;
    const count = Math.max(3, Math.min(10, rawCount));
    const missedFromQuizId =
      typeof args.missedFromQuizId === 'string' && args.missedFromQuizId.trim()
        ? args.missedFromQuizId.trim()
        : null;
    const priorQuiz = missedFromQuizId ? list.find((item) => item.id === missedFromQuizId) : undefined;
    const missedQuestions = priorQuiz
      ? priorQuiz.questions.filter((q) => q.verdict !== 'correct')
      : [];
    const pool = buildPreviewQuestionPool(topicLabel);
    const generatedQuestions: QuizQuestionView[] = [];

    for (const missed of missedQuestions) {
      if (generatedQuestions.length >= count) break;
      const id = crypto.randomUUID();
      const isMc = missed.kind === 'mc' && Array.isArray(missed.choices) && missed.choices.length > 0;
      const correctChoice = isMc
        ? typeof missed.correctChoice === 'number'
          ? missed.correctChoice
          : 0
        : null;
      previewQuizSolutions.set(
        id,
        previewQuizSolutions.get(missed.id) ??
          (isMc && correctChoice !== null
            ? `Option ${String.fromCharCode(65 + correctChoice)} is correct. Review the key relationship and why the other choices fail.`
            : 'Restate the governing principle clearly and verify every assumption and unit.'),
      );
      generatedQuestions.push({
        id,
        prompt: `Retest: ${missed.prompt}`,
        kind: isMc ? 'mc' : missed.kind || 'short-answer',
        ...(isMc ? { choices: copy(missed.choices), correctChoice } : { correctChoice: null }),
        hint: null,
        answer: '',
        usedHint: false,
        verdict: null,
        feedback: null,
        solution: null,
      });
    }

    for (let i = 0; generatedQuestions.length < count && i < pool.length; i++) {
      const tpl = pool[i];
      const id = crypto.randomUUID();
      previewQuizSolutions.set(id, tpl.solution);
      generatedQuestions.push({
        id,
        prompt: tpl.prompt,
        kind: tpl.kind,
        ...(tpl.kind === 'mc' && tpl.choices
          ? { choices: copy(tpl.choices), correctChoice: tpl.correctChoice ?? 0 }
          : { correctChoice: null }),
        hint: null,
        answer: '',
        usedHint: false,
        verdict: null,
        feedback: null,
        solution: null,
      });
    }

    const sources = previewWorkspaceSources(courseId);
    const quiz: CourseQuizView = {
      id: crypto.randomUUID(),
      projectId: courseId,
      chatId: typeof args.chatId === 'string' ? args.chatId : null,
      concept,
      title: missedFromQuizId ? `${topicLabel} missed-item retest` : `${topicLabel} practice test`,
      createdAt: now,
      gradedAt: null,
      sources,
      questions: generatedQuestions,
    };
    list.unshift(quiz);
    recordWorkspaceActivity();
    return copy(quiz);
  }

  if (command === 'course_grade_quiz') {
    const quiz = (workspaceQuizzes.get(courseId) ?? []).find((item) => item.id === args.quizId);
    if (!quiz) throw new Error('Practice test not found.');
    const answers = Array.isArray(args.answers) ? (args.answers as QuizAnswerInput[]) : [];
    const byId = new Map(answers.map((entry) => [entry.questionId, String(entry.answer ?? '')]));
    const fallbackSolutions = [
      'State the core principle clearly, name the conditions under which it holds, and connect each term to what happens physically or conceptually.',
      'Using $a = F / m$, the acceleration is $6 / 2 = 3\\,\\text{m/s}^2$. Doubling the mass to $4\\,\\text{kg}$ halves the acceleration to $1.5\\,\\text{m/s}^2$.',
      'A common mistake is confusing a single quantity with the net or combined effect, or forgetting units. Check whether the sign and magnitude make sense at extreme values.',
    ];
    quiz.questions.forEach((question, index) => {
      const rawAnswer = (byId.get(question.id) ?? question.answer).trim();
      question.answer = byId.get(question.id) ?? question.answer;
      const isMc =
        question.kind === 'mc' && Array.isArray(question.choices) && question.choices.length > 0;
      if (isMc) {
        const expected = typeof question.correctChoice === 'number' ? question.correctChoice : 0;
        question.correctChoice = expected;
        const chosen = /^[0-3]$/.test(rawAnswer) ? Number(rawAnswer) : NaN;
        const letter = String.fromCharCode(65 + expected);
        question.solution =
          previewQuizSolutions.get(question.id) ??
          `Option ${letter} (${question.choices![expected] ?? ''}) is correct.`;
        if (Number.isNaN(chosen) || chosen < 0 || chosen >= question.choices!.length) {
          question.verdict = 'incorrect';
          question.feedback = `No option was selected. Option ${letter} is correct.`;
        } else if (chosen === expected) {
          question.verdict = 'correct';
          question.feedback = `Correct — option ${letter} matches the governing relationship.`;
        } else {
          question.verdict = 'incorrect';
          question.feedback = `Not quite. Option ${letter} is correct — review the worked answer below.`;
        }
        return;
      }

      question.correctChoice = question.correctChoice ?? null;
      question.solution =
        previewQuizSolutions.get(question.id) ?? fallbackSolutions[index % fallbackSolutions.length];
      if (!rawAnswer) {
        question.verdict = 'incorrect';
        question.feedback =
          'No answer was written. Read the worked answer and try summarizing the key step in your own words.';
      } else if (rawAnswer.length < 18) {
        question.verdict = 'partial';
        question.feedback =
          'Good start. In the Mac app your tutor grades full reasoning — try adding a brief explanation of why this holds.';
      } else {
        question.verdict = 'correct';
        question.feedback = 'Clear, well-structured response in this synthetic preview.';
      }
    });
    quiz.gradedAt = now;
    recordWorkspaceActivity();
    return copy(quiz);
  }

  throw new Error(`Unknown preview workspace command: ${command}`);
}
