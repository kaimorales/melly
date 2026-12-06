import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { Course } from './course-api';
import { materialsApi, type CourseGuidance } from './course-materials-api';
import { CourseCitation } from './CourseMaterials';
import { CourseSkillEditor } from './CourseSkillEditor';
import { Dialog } from './dialogs';
import { Icon } from './icons';
import {
  planApi,
  type AgendaItem,
  type CoursePlan,
  type ExamAgenda,
  type PlanEdit,
  type PlanNode,
  type PlanSuggestion,
} from './course-plan-api';
import { lesson, type CourseProgress } from './course-lesson-api';
import { knowledge, type Evidence } from './knowledge-api';
import type { TutorRequest } from './useCourseTutor';
import { describeLocation } from './study-types';
import './course-plan.css';

interface Props {
  course: Course;
  plan: CoursePlan;
  agenda: ExamAgenda | null;
  progress: CourseProgress | null;
  tutor: TutorRequest;
  hasSyllabus: boolean;
  configured: boolean;
  pending: boolean;
  change: (plan: CoursePlan) => void;
  study: (concept: string, kind?: AgendaItem['kind']) => void;
  quiz?: (concept: string) => void;
  materials: () => void;
  details: () => void;
  settings: () => void;
  onProgressChange?: (value: CourseProgress) => void;
}

function SyllabusScope({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<CourseGuidance[] | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    setItems(null);
    void materialsApi
      .guidance(projectId)
      .then((result) => {
        if (!cancelled) setItems(result);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  return (
    <div className="plan-syllabus">
      {error ? (
        <p role="alert">{error}</p>
      ) : items ? (
        items.length ? (
          items.map(({ kind, source }) => (
            <div key={source.id + source.locator + source.quote}>
              <strong>{kind === 'assessment' ? 'Assessment scope' : 'Prerequisite'}</strong>
              <p>{source.quote}</p>
              <CourseCitation projectId={projectId} source={source} label={source.title} />
            </div>
          ))
        ) : (
          <p>No explicit exam topics or prerequisites found.</p>
        )
      ) : (
        <p role="status">Opening syllabus…</p>
      )}
    </div>
  );
}

const outcomeLabels: Record<string, string> = {
  correct: 'Correct',
  partial: 'Partly there',
  incorrect: 'Needs another try',
  ungraded: 'Needs checking',
};

function friendlyConceptState(c: CourseProgress['concepts'][number]) {
  const mastered = !!c.mastered || c.state === 'retained';
  const demonstrated = !mastered && (!!c.demonstrated || c.state === 'demonstrated');
  if (c.state === 'review-due') return mastered ? 'Mastered · Review' : 'Time to review';
  if (mastered) return 'Mastered';
  if (demonstrated) return 'Got it';
  if (c.attempts) return 'In progress';
  return 'Started';
}

function SkillEvidence({
  projectId,
  concept,
  onProgressChange,
}: {
  projectId: string;
  concept: string;
  onProgressChange?: (value: CourseProgress) => void;
}) {
  const [items, setItems] = useState<Evidence[] | null>(null);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [flagging, setFlagging] = useState('');
  const [reason, setReason] = useState('');
  const version = useRef(0);

  useEffect(() => {
    const current = ++version.current;
    setItems(null);
    setNextPage(null);
    setError('');
    setFlagging('');
    setReason('');
    setLoading(true);
    knowledge
      .detail(projectId, concept)
      .then((detail) => {
        if (version.current !== current) return;
        setItems(detail.evidence);
        setNextPage(detail.nextEvidence);
      })
      .catch((e) => {
        if (version.current === current) setError(String(e));
      })
      .finally(() => {
        if (version.current === current) setLoading(false);
      });
    return () => {
      version.current += 1;
    };
  }, [projectId, concept]);

  const older = async () => {
    if (!nextPage || loading) return;
    const current = version.current;
    setLoading(true);
    setError('');
    try {
      const page = await knowledge.evidence(projectId, concept, nextPage);
      if (version.current !== current) return;
      setItems((old) => [...(old ?? []), ...page.items]);
      setNextPage(page.next);
    } catch (e) {
      if (version.current === current) setError(String(e));
    } finally {
      if (version.current === current) setLoading(false);
    }
  };

  const flag = async (attemptId: string) => {
    if (!reason.trim() || loading) return;
    const current = version.current;
    const targetLen = items?.length ?? 0;
    setLoading(true);
    setError('');
    try {
      await backend.invoke('course_flag_feedback', {
        courseId: projectId,
        attemptId,
        reason: reason.trim(),
      });
      const [result, path] = await Promise.all([
        knowledge.detail(projectId, concept),
        lesson.progress(projectId),
      ]);
      const refreshed = [...result.evidence];
      let cursor = result.nextEvidence;
      while (cursor && refreshed.length < targetLen) {
        const page = await knowledge.evidence(projectId, concept, cursor);
        refreshed.push(...page.items);
        cursor = page.next;
      }
      if (version.current !== current) return;
      setItems(refreshed);
      setNextPage(cursor);
      onProgressChange?.(path);
      setFlagging('');
      setReason('');
    } catch (e) {
      if (version.current === current) setError(String(e));
    } finally {
      if (version.current === current) setLoading(false);
    }
  };

  return (
    <div className="plan-evidence">
      {items === null ? (
        error ? (
          <p role="alert">{error}</p>
        ) : (
          <p role="status">Opening your work…</p>
        )
      ) : (
        <>
          {items.length ? (
            items.map((e) => {
              const outcome = e.correction?.outcome || e.proposal?.outcome || e.outcome;
              const outcomeText = outcomeLabels[outcome] || outcome;
              const feedbackReason = e.correction?.reason || e.proposal?.reason || e.reason;
              return (
                <article key={e.id}>
                  <small>
                    {new Date(e.at).toLocaleDateString()} · {e.usedHint ? 'With help' : 'On your own'} ·{' '}
                    {e.challenge ? 'Flagged' : outcomeText}
                  </small>
                  <p>{e.question}</p>
                  <blockquote>{e.firstAnswer}</blockquote>
                  {e.revision && <p>Revision · {e.revision}</p>}
                  {e.challenge && (
                    <p>
                      <strong>Your flag</strong> · {e.challenge}
                    </p>
                  )}
                  {(e.challenge || feedbackReason) && (
                    <p>
                      {e.challenge && <strong>Original assessment · {outcomeText}. </strong>}
                      {feedbackReason}
                    </p>
                  )}
                  {e.source && <CourseCitation projectId={projectId} source={e.source} />}
                  {!e.challenge &&
                    e.variant.startsWith('course:') &&
                    (e.proposal || e.outcome !== 'ungraded') &&
                    (flagging === e.id ? (
                      <form
                        className="plan-flag-form"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void flag(e.id);
                        }}
                      >
                        <label htmlFor={`plan-flag-${e.id}`}>What should be checked?</label>
                        <textarea
                          id={`plan-flag-${e.id}`}
                          autoFocus
                          rows={2}
                          value={reason}
                          maxLength={600}
                          onChange={(event) => setReason(event.target.value)}
                        />
                        <div className="plan-actions">
                          <button className="button primary" disabled={loading || !reason.trim()}>
                            Save flag
                          </button>
                          <button
                            className="button"
                            type="button"
                            disabled={loading}
                            onClick={() => {
                              setFlagging('');
                              setReason('');
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="button"
                        disabled={loading}
                        onClick={() => {
                          setFlagging(e.id);
                          setReason('');
                        }}
                      >
                        Flag feedback
                      </button>
                    ))}
                </article>
              );
            })
          ) : (
            <p>No attempts yet.</p>
          )}
          {nextPage && (
            <button type="button" className="button" disabled={loading} onClick={() => void older()}>
              Show older attempts
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </>
      )}
    </div>
  );
}

export function CourseStudyPlan({
  course,
  plan,
  agenda,
  progress,
  tutor,
  configured,
  hasSyllabus,
  pending,
  change,
  study,
  quiz,
  materials,
  settings,
  onProgressChange,
}: Props) {
  const [picked, setPicked] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [planMenuOpen, setPlanMenuOpen] = useState(false);
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [syllabusOpen, setSyllabusOpen] = useState(false);
  const [otherOpen, setOtherOpen] = useState(false);
  const [evidenceNode, setEvidenceNode] = useState<PlanNode | null>(null);
  const [otherEvidence, setOtherEvidence] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ node?: PlanNode } | null>(null);
  const [question, setQuestion] = useState('');
  const [suggestion, setSuggestion] = useState<PlanSuggestion | null>(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!planMenuOpen && !nodeMenuOpen) return;
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (planMenuOpen && !target?.closest('[data-plan-menu-root]')) {
        setPlanMenuOpen(false);
      }
      if (nodeMenuOpen && !target?.closest('[data-node-menu-root]')) {
        setNodeMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if ((event.target as Element | null)?.closest('.dialog-backdrop')) return;
      event.stopPropagation();
      setPlanMenuOpen(false);
      setNodeMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [planMenuOpen, nodeMenuOpen]);

  const nodes = plan.nodes,
    byId = new Map(nodes.map((n) => [n.id, n]));
  const next = agenda?.items[0];
  const states = new Map(progress?.concepts.map((c) => [c.name, c]));
  const index = new Map<string | null, PlanNode[]>();
  for (const n of nodes) {
    const parent = byId.has(n.parentId ?? '') ? n.parentId : null;
    const group = index.get(parent) ?? [];
    group.push(n);
    index.set(parent, group);
  }
  const upNextRoute = new Set<string>();
  for (
    let n: PlanNode | undefined = next?.skillId ? byId.get(next.skillId) : undefined;
    n && !upNextRoute.has(n.id);
    n = byId.get(n.parentId ?? '')
  ) {
    upNextRoute.add(n.id);
  }
  for (
    let n: PlanNode | undefined = picked ? byId.get(picked) : undefined;
    n && !upNextRoute.has(n.id);
    n = byId.get(n.parentId ?? '')
  ) {
    upNextRoute.add(n.id);
  }
  const updateSet = (old: Set<string>, id: string, on: boolean) => {
    const result = new Set(old);
    if (on) result.add(id);
    else result.delete(id);
    return result;
  };
  const toggleBranch = (n: PlanNode, open: boolean) => {
    setCollapsed((old) => updateSet(old, n.id, open));
    setExpanded((old) => updateSet(old, n.id, !open));
  };
  const jumpToNode = (target: PlanNode) => {
    setNodeMenuOpen(false);
    const ancestors: string[] = [];
    for (
      let cur: PlanNode | undefined = target;
      cur && !ancestors.includes(cur.id);
      cur = byId.get(cur.parentId ?? '')
    ) {
      ancestors.push(cur.id);
    }
    setCollapsed((old) => {
      const nextCollapsed = new Set(old);
      for (const id of ancestors) nextCollapsed.delete(id);
      return nextCollapsed;
    });
    setExpanded((old) => {
      const nextExpanded = new Set(old);
      for (const id of ancestors) nextExpanded.add(id);
      return nextExpanded;
    });
    if (!index.get(target.id)?.length) {
      setPicked(target.id);
    } else {
      setPicked('');
    }
  };
  async function save(revision: string, edits: PlanEdit[]) {
    const result = await planApi.apply(course.id, revision, edits);
    change(result);
    setSuggestion(null);
  }
  async function run(task: () => Promise<void>) {
    if (busy || pending) return;
    setBusy(true);
    setError('');
    try {
      await task();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  function branch(parent: string | null, depth: number) {
    const list = index.get(parent);
    if (!list?.length) return null;
    return (
      <ul className="plan-branches">
        {list.map((n) => {
          const children = index.get(n.id);
          const hasChildren = !!children?.length;
          const open =
            !collapsed.has(n.id) &&
            (expanded.has(n.id) || upNextRoute.has(n.id) || (depth === 0 && list.length === 1));
          const isPicked = !hasChildren && picked === n.id;
          const s = states.get(n.concept);
          const mastered = !!s?.mastered || s?.state === 'retained';
          const demonstrated = !mastered && (!!s?.demonstrated || s?.state === 'demonstrated');
          const reviewDue = s?.state === 'review-due';
          const status = reviewDue
            ? 'Review'
            : mastered
              ? 'Mastered'
              : next?.skillId === n.id
                ? 'Up next'
                : demonstrated
                  ? 'Got it'
                  : s?.attempts
                    ? 'In progress'
                    : '';
          const nodeAgenda = agenda?.items.find((i) => i.skillId === n.id || i.concept === n.concept);
          const prereqs = n.prerequisiteIds
            .map((id) => byId.get(id))
            .filter((p): p is PlanNode => !!p);
          return (
            <li key={n.id}>
              <div className="plan-row">
                {hasChildren ? (
                  <button
                    type="button"
                    className="icon-button plan-fold"
                    aria-label={(open ? 'Collapse ' : 'Expand ') + n.label}
                    aria-expanded={open}
                    onClick={() => toggleBranch(n, open)}
                  >
                    <Icon name="chevron" />
                  </button>
                ) : (
                  <span className="plan-indent" />
                )}
                <button
                  type="button"
                  className={
                    'plan-node' +
                    (mastered ? ' mastered' : demonstrated ? ' demonstrated' : '') +
                    (reviewDue ? ' review-due' : '')
                  }
                  aria-expanded={hasChildren ? open : undefined}
                  aria-pressed={!hasChildren ? isPicked : undefined}
                  onClick={() => {
                    if (hasChildren) {
                      toggleBranch(n, open);
                    } else {
                      setNodeMenuOpen(false);
                      setPicked((cur) => (cur === n.id ? '' : n.id));
                    }
                  }}
                >
                  <span className="plan-dot" aria-hidden="true">
                    {(mastered || demonstrated) && <Icon name="check" />}
                  </span>
                  <span>{n.label}</span>
                  {status && <small>{status}</small>}
                </button>
                {hasChildren && (
                  <button
                    type="button"
                    className="icon-button plan-row-more"
                    aria-label={'Edit ' + n.label}
                    title="Edit topic"
                    onClick={() => {
                      setPlanMenuOpen(false);
                      setNodeMenuOpen(false);
                      setEditor({ node: n });
                    }}
                  >
                    <Icon name="more" className="small" />
                  </button>
                )}
              </div>
              {isPicked && (
                <div className="plan-node-actions">
                  <button
                    type="button"
                    className="button primary"
                    onClick={() => study(n.concept, nodeAgenda?.kind)}
                  >
                    {quiz
                      ? 'Study in chat'
                      : nodeAgenda?.kind === 'review' || reviewDue
                        ? 'Review now'
                        : nodeAgenda?.kind === 'rehearse'
                          ? 'Practice for exam'
                          : nodeAgenda?.kind === 'resume'
                            ? 'Continue'
                            : 'Start lesson'}
                  </button>
                  {quiz && (
                    <button type="button" className="button" onClick={() => quiz(n.concept)}>
                      Take a quiz
                    </button>
                  )}
                  <div className="plan-node-menu-wrap" data-node-menu-root>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={'Options for ' + n.label}
                      aria-haspopup="menu"
                      aria-expanded={nodeMenuOpen}
                      onClick={() => {
                        setPlanMenuOpen(false);
                        setNodeMenuOpen((v) => !v);
                      }}
                    >
                      <Icon name="more" className="small" />
                    </button>
                    {nodeMenuOpen && (
                      <div className="menu plan-node-menu" role="menu">
                        {n.sources.length > 0 && (
                          <div className="plan-node-sources">
                            <div className="menu-label">From your files</div>
                            {n.sources.map((src) => (
                              <CourseCitation
                                key={src.id + src.locator}
                                projectId={course.id}
                                source={src}
                                label={src.title + ' · ' + describeLocation(src)}
                              />
                            ))}
                          </div>
                        )}
                        {!!s?.attempts && (
                          <button
                            type="button"
                            role="menuitem"
                            className="menu-item"
                            onClick={() => {
                              setNodeMenuOpen(false);
                              setEvidenceNode(n);
                            }}
                          >
                            Past work
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          className="menu-item"
                          onClick={() => {
                            setNodeMenuOpen(false);
                            setEditor({ node: n });
                          }}
                        >
                          Edit topic
                        </button>
                        {prereqs.length > 0 && (
                          <div className="plan-node-prereqs">
                            <div className="menu-label">Learn first</div>
                            {prereqs.map((prereq) => (
                              <button
                                key={prereq.id}
                                type="button"
                                role="menuitem"
                                className="menu-item"
                                onClick={() => jumpToNode(prereq)}
                              >
                                {prereq.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
              {children && open && branch(n.id, depth + 1)}
            </li>
          );
        })}
      </ul>
    );
  }
  const leafNodes = nodes.filter((n) => !index.get(n.id)?.length);
  const leafCount = leafNodes.length;
  const masteredCount = leafNodes.filter((n) => {
    const s = states.get(n.concept);
    return !!s?.mastered || s?.state === 'retained';
  }).length;
  const planConcepts = new Set(nodes.map((n) => n.concept));
  const other = (progress?.concepts ?? []).filter(
    (c) => !planConcepts.has(c.name) && (c.attempts > 0 || c.sessionId),
  );
  return (
    <section className="study-plan" aria-label="Study plan">
      <div className="plan-heading">
        <div className="plan-heading-title">
          <h1>Roadmap</h1>
          {leafCount > 0 && (
            <span className="plan-count">
              {masteredCount > 0
                ? `${masteredCount}/${leafCount} mastered`
                : leafCount === 1
                  ? '1 topic'
                  : `${leafCount} topics`}
            </span>
          )}
        </div>
        <div className="plan-menu-wrap" data-plan-menu-root>
          <button
            type="button"
            className="icon-button"
            aria-label="Roadmap options"
            aria-haspopup="menu"
            aria-expanded={planMenuOpen}
            onClick={() => {
              setNodeMenuOpen(false);
              setPlanMenuOpen((open) => !open);
            }}
          >
            <Icon name="more" />
          </button>
          {planMenuOpen && (
            <div className="menu plan-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setPlanMenuOpen(false);
                  setEditor({});
                }}
              >
                Add topic
              </button>
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                onClick={() => {
                  setPlanMenuOpen(false);
                  setAdjustOpen(true);
                }}
              >
                Adjust with Melly…
              </button>
              {hasSyllabus && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    setPlanMenuOpen(false);
                    setSyllabusOpen(true);
                  }}
                >
                  Syllabus notes
                </button>
              )}
              {other.length > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => {
                    setPlanMenuOpen(false);
                    setOtherOpen(true);
                  }}
                >
                  Earlier work ({other.length})
                </button>
              )}
              {plan.canUndo && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={busy || pending}
                  onClick={() => {
                    setPlanMenuOpen(false);
                    void run(async () => {
                      const p = await planApi.undo(course.id, plan.revision);
                      change(p);
                      setSuggestion(null);
                    });
                  }}
                >
                  Undo last change
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      {plan.changeSummary && (
        <p className="plan-change" role="status">
          {plan.changeSummary}
        </p>
      )}
      {!nodes.length ? (
        <p>
          Add slides, notes, or a PDF to build your study plan.{' '}
          <button type="button" className="button" onClick={materials}>
            Open files
          </button>
        </p>
      ) : (
        <nav className="plan-tree" aria-label="Topics in learning order">
          {branch(null, 0)}
        </nav>
      )}
      {error && !adjustOpen && (
        <p className="course-error" role="alert">
          {error}
        </p>
      )}
      {adjustOpen && (
        <Dialog
          title="Adjust roadmap"
          onClose={() => {
            if (!busy) setAdjustOpen(false);
          }}
        >
          <form
            className="composer plan-request"
            onSubmit={(e) => {
              e.preventDefault();
              if (!question.trim()) return;
              void run(async () => {
                const s = await tutor((route) => planApi.ask(route, question.trim()));
                setSuggestion(s);
              });
            }}
          >
            <label htmlFor="plan-question">Ask Melly about your plan</label>
            <textarea
              id="plan-question"
              data-autofocus
              rows={3}
              maxLength={1200}
              placeholder="My exam covers Chapters 1–3 next Friday. What should I focus on?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <div className="composer-controls">
              {configured ? (
                <button className="button primary" disabled={busy || pending || !question.trim()}>
                  Ask Melly
                </button>
              ) : (
                <button
                  type="button"
                  className="button"
                  onClick={() => {
                    setAdjustOpen(false);
                    settings();
                  }}
                >
                  Choose a tutor
                </button>
              )}
            </div>
          </form>
          {suggestion && (
            <section className="plan-suggestion" aria-label="Melly’s suggestion">
              <p>{suggestion.text}</p>
              {suggestion.edits.length > 0 && (
                <ul>
                  {suggestion.edits.map((edit, i) => (
                    <li key={i}>
                      {
                        {
                          add: 'Add',
                          remove: 'Remove',
                          rename: 'Rename',
                          move: 'Move',
                          setPrerequisites: 'Update topics to learn first',
                        }[edit.kind]
                      }{' '}
                      ·{' '}
                      {('label' in edit
                        ? edit.label
                        : (suggestion.preview.nodes.find((n) => n.id === edit.id)?.label ??
                          byId.get(edit.id)?.label)) || 'Topic'}
                    </li>
                  ))}
                </ul>
              )}
              <div className="plan-actions">
                {suggestion.edits.length > 0 && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy || pending || suggestion.expectedRevision !== plan.revision}
                    onClick={() =>
                      void run(async () => {
                        await save(suggestion.expectedRevision, suggestion.edits);
                        setQuestion('');
                        setAdjustOpen(false);
                      })
                    }
                  >
                    Apply changes
                  </button>
                )}
                <button type="button" className="button" onClick={() => setSuggestion(null)}>
                  Dismiss
                </button>
              </div>
              {suggestion.edits.length > 0 && suggestion.expectedRevision !== plan.revision && (
                <small>Your plan has changed. Ask again for an updated suggestion.</small>
              )}
            </section>
          )}
          {error && (
            <p className="course-error" role="alert">
              {error}
            </p>
          )}
        </Dialog>
      )}
      {syllabusOpen && hasSyllabus && (
        <Dialog title="Syllabus notes" onClose={() => setSyllabusOpen(false)}>
          <SyllabusScope key={course.id + plan.revision} projectId={course.id} />
        </Dialog>
      )}
      {otherOpen && other.length > 0 && (
        <Dialog title="Earlier work" onClose={() => setOtherOpen(false)}>
          <ul className="plan-other-list">
            {other.map((c) => {
              const showWork = otherEvidence.has(c.name);
              const reviewDue = c.state === 'review-due';
              return (
                <li key={c.name}>
                  <div className="plan-other-row">
                    <div>
                      <strong>{c.label ?? c.name}</strong>
                      <small>{friendlyConceptState(c)}</small>
                    </div>
                    <div className="plan-actions">
                      <button
                        type="button"
                        className="button"
                        aria-expanded={showWork}
                        onClick={() => setOtherEvidence((old) => updateSet(old, c.name, !showWork))}
                      >
                        See my work
                      </button>
                      <button
                        type="button"
                        className="button"
                        onClick={() => {
                          setOtherOpen(false);
                          study(c.name, reviewDue ? 'review' : undefined);
                        }}
                      >
                        {reviewDue ? 'Review' : 'Study'}
                      </button>
                    </div>
                  </div>
                  {showWork && (
                    <SkillEvidence
                      projectId={course.id}
                      concept={c.name}
                      onProgressChange={onProgressChange}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </Dialog>
      )}
      {evidenceNode && (
        <Dialog title={evidenceNode.label} onClose={() => setEvidenceNode(null)}>
          <SkillEvidence
            key={evidenceNode.id}
            projectId={course.id}
            concept={evidenceNode.concept}
            onProgressChange={onProgressChange}
          />
        </Dialog>
      )}
      {editor && (
        <CourseSkillEditor plan={plan} node={editor.node} save={save} close={() => setEditor(null)} />
      )}
    </section>
  );
}
