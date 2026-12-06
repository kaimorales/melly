// In-memory browser fixture. The installed app always uses SQLite and the native planner.
import type { Course } from './course-api';
import { courseMaterialsPreview } from './course-materials-preview';
import type { OutlineItem } from './course-materials-api';
import type { CoursePlan, PlanNode, PlanEdit, ExamAgenda } from './course-plan-api';
import type { StudySource } from './study-types';
import type { CourseProgress } from './course-lesson-api';

type Fixture = { plan: CoursePlan; previous: PlanNode[] | null; signature: string };
const fixtures = new Map<string, Fixture>();
export function previewPlan(
  command: string,
  args: Record<string, unknown>,
  course: Course,
  progress: () => CourseProgress,
) {
  const id = course.id;
  const outline = courseMaterialsPreview('course_outline', { projectId: id }) as OutlineItem[];
  const signature = JSON.stringify(outline);
  let f = fixtures.get(id);
  if (!f) {
    f = {
      plan: { revision: '0', nodes: [], canUndo: false, changeSummary: null },
      previous: null,
      signature: 'new',
    };
    fixtures.set(id, f);
  }
  if (f.signature !== signature) {
    const sourceNodes: PlanNode[] = outline.map((o, i) => {
      const old = f!.plan.nodes.find((n) => n.concept === o.name);
      const sources = o.sourceId
        ? [
            courseMaterialsPreview('course_open_source', {
              projectId: id,
              sourceId: o.sourceId,
            }) as StudySource,
          ]
        : [];
      return old
        ? { ...old, sources }
        : {
            id: 'preview-' + i + '-' + o.name,
            label: o.name,
            concept: o.name,
            origin: 'material',
            parentId: null,
            prerequisiteIds: [],
            sources,
          };
    });
    if (sourceNodes.length > 1) sourceNodes[1].prerequisiteIds = [sourceNodes[0].id];
    f.plan = {
      revision: crypto.randomUUID(),
      nodes: [...sourceNodes, ...f.plan.nodes.filter((n) => n.origin === 'learner')],
      canUndo: false,
      changeSummary: null,
    };
    f.previous = null;
    f.signature = signature;
  }
  const plan = f.plan;
  if (command === 'course_study_plan') return structuredClone(plan);
  if (command === 'course_plan_tutor')
    return {
      text: 'The Mac app uses your chosen tutor to revise the plan. You can edit these sample skills directly.',
      expectedRevision: plan.revision,
      edits: [],
      preview: structuredClone(plan),
    };
  if (command === 'course_exam_agenda') {
    const p = progress();
    const target = plan.nodes.find((n) => n.concept === p.nextConcept) ?? plan.nodes[0];
    const state = p.concepts.find((c) => c.name === target?.concept);
    const minutes = Math.min(course.minutes ?? 15, 10);
    const days = course.examDate
      ? Math.round((Date.parse(course.examDate) - Date.parse(String(args.today))) / 86400000)
      : null;
    return {
      examDate: course.examDate,
      daysUntilExam: days,
      dailyMinutes: course.minutes ?? 15,
      scheduledMinutes: target ? minutes : 0,
      dueCount: p.dueCount,
      uncoveredCount: 0,
      items: target
        ? [
            {
              skillId: target.id,
              concept: target.concept,
              sessionId: state?.sessionId ?? null,
              dueAt: state?.dueAt ?? null,
              demonstrated: !!state?.demonstrated || state?.state === 'demonstrated' || state?.state === 'retained',
              mastered: !!state?.mastered || state?.state === 'retained',
              kind: state?.state === 'review-due' ? 'review' : state?.sessionId ? 'resume' : 'learn',
              minutes,
              reason: 'Start with the next idea from your course material.',
            },
          ]
        : [],
    } satisfies ExamAgenda;
  }
  if (args.expectedRevision !== plan.revision)
    throw new Error('The plan changed. Open it again before saving.');
  let nodes = structuredClone(plan.nodes);
  if (command === 'course_undo_plan') {
    if (!f.previous) throw new Error('There is no change to undo.');
    nodes = f.previous;
    f.previous = null;
  } else {
    const edits = args.edits as PlanEdit[];
    for (const edit of edits) {
      let node = nodes.find((n) => n.id === edit.id);
      if (edit.kind === 'add') {
        node = { ...edit, concept: edit.label, origin: 'learner', sources: edit.sources ?? [] };
        nodes.push(node);
      }
      if (!node) throw new Error('This skill is no longer available.');
      if (edit.kind === 'rename') node.label = edit.label;
      if (edit.kind === 'setPrerequisites') node.prerequisiteIds = edit.prerequisiteIds;
      if (edit.kind === 'remove') {
        nodes = nodes.filter((n) => n.id !== edit.id);
        for (const n of nodes) {
          if (n.parentId === edit.id) n.parentId = node.parentId;
          n.prerequisiteIds = n.prerequisiteIds.filter((p) => p !== edit.id);
        }
      }
      if (edit.kind === 'add' || edit.kind === 'move') {
        node.parentId = edit.parentId;
        nodes = nodes.filter((n) => n !== node);
        const pos = nodes.findIndex((n) => n.id === edit.beforeId);
        nodes.splice(pos < 0 ? nodes.length : pos, 0, node);
      }
    }
    f.previous = plan.nodes;
  }
  f.plan = {
    nodes,
    revision: crypto.randomUUID(),
    canUndo: !!f.previous,
    changeSummary: command === 'course_undo_plan' ? 'Restored the previous plan.' : 'Study plan updated.',
  };
  return structuredClone(f.plan);
}
