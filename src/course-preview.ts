// Browser-only synthetic lessons. Desktop calls always go to the native controller.
import type { Course } from './course-api';
import type { LessonView } from './course-lesson-api';
import type { StudySource } from './study-types';
import type { Evidence } from './knowledge-api';
import { courseMaterialsPreview } from './course-materials-preview';
import type { OutlineItem } from './course-materials-api';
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
      return {
        name,
        state:
          l?.v.dueAt && l.v.dueAt <= Date.now()
            ? 'review-due'
            : l?.v.stage === 'complete' &&
                l.evidence.some(
                  (e) =>
                    e.variant.startsWith('course:transfer:') &&
                    e.outcome === 'correct' &&
                    !e.usedHint &&
                    !e.challenge,
                )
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
    (action === 'answer' || ((action === 'hint' || action === 'reveal') && a.answer)) &&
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
  if (action === 'hint' || action === 'reveal') {
    v.assisted = true;
    if (action === 'hint') v.hint = 'Identify the net force and how it relates to acceleration.';
    else if (q) v.solution = solutions[q];
  }
  if (action === 'revise') {
    const attempt = l.evidence.find((item) => item.id === v.exerciseId);
    if (!attempt) throw new Error('Save your first answer before revising it.');
    attempt.revision = String(a.answer);
    v.revision = attempt.revision;
  }
  if (action === 'continue' || action === 'review' || command === 'course_new_review') {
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
    if (next === 'complete') v.dueAt = Date.now() + 86400000;
  }
  return copy(v);
}
export function hasPreviewCourse(id: string) {
  return courses.some((c) => c.id === id);
}
