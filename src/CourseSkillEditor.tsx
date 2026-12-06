import { useState } from 'react';
import { Dialog } from './dialogs';
import type { CoursePlan, PlanEdit, PlanNode } from './course-plan-api';

interface Props {
  plan: CoursePlan;
  node?: PlanNode;
  close: () => void;
  save: (revision: string, edits: PlanEdit[]) => Promise<void>;
}
export function CourseSkillEditor({ plan, node, close, save }: Props) {
  const [initial] = useState(plan);
  const [name, setName] = useState(node?.label ?? '');
  const [parent, setParent] = useState(node?.parentId ?? '');
  const siblings = initial.nodes.filter((n) => n.parentId === (parent || null));
  const [place, setPlace] = useState(
    node ? (siblings[siblings.findIndex((n) => n.id === node.id) + 1]?.id ?? '') : '',
  );
  const [prerequisites, setPrerequisites] = useState(node?.prerequisiteIds ?? []);
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const descendants = new Set<string>();
  if (node) {
    const queue = [node.id];
    while (queue.length) {
      const id = queue.pop()!;
      if (descendants.has(id)) continue;
      descendants.add(id);
      for (const n of initial.nodes) if (n.parentId === id) queue.push(n.id);
    }
  }
  async function submit() {
    const id = node?.id ?? crypto.randomUUID();
    const label = name.trim(),
      parentId = parent || null,
      beforeId = place || null;
    const edits: PlanEdit[] = [];
    if (removing) edits.push({ kind: 'remove', id });
    else if (!node)
      edits.push({ kind: 'add', id, label, parentId, beforeId, prerequisiteIds: prerequisites });
    else {
      if (label !== node.label) edits.push({ kind: 'rename', id, label });
      const oldSiblings = initial.nodes.filter((n) => n.parentId === node.parentId);
      const oldBefore = oldSiblings[oldSiblings.findIndex((n) => n.id === id) + 1]?.id ?? null;
      if (parentId !== node.parentId || beforeId !== oldBefore)
        edits.push({ kind: 'move', id, parentId, beforeId });
      if (
        node.prerequisiteIds.length !== prerequisites.length ||
        prerequisites.some((p) => !node.prerequisiteIds.includes(p))
      )
        edits.push({ kind: 'setPrerequisites', id, prerequisiteIds: prerequisites });
    }
    if (!edits.length) {
      close();
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(initial.revision, edits);
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={removing ? 'Remove this topic?' : node ? 'Edit topic' : 'Add a topic'}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <form
        className="course-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        {removing ? (
          <p>Remove “{node?.label}” from your plan? Your past answers stay saved.</p>
        ) : (
          <>
            <label>
              Topic name
              <input
                required
                data-autofocus
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              Inside section
              <select
                value={parent}
                onChange={(e) => {
                  setParent(e.target.value);
                  setPlace('');
                }}
              >
                <option value="">Top level</option>
                {initial.nodes
                  .filter((n) => !descendants.has(n.id))
                  .map((n) => (
                    <option value={n.id} key={n.id}>
                      {n.label}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Put before
              <select value={place} onChange={(e) => setPlace(e.target.value)}>
                <option value="">At the end</option>
                {siblings
                  .filter((n) => n.id !== node?.id)
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
              </select>
            </label>
            {initial.nodes.length > (node ? 1 : 0) && (
              <details className="plan-prerequisites">
                <summary>
                  Helpful to learn first{prerequisites.length ? ' · ' + prerequisites.length : ''}
                </summary>
                {initial.nodes
                  .filter((n) => n.id !== node?.id)
                  .map((n) => (
                    <label key={n.id}>
                      <input
                        type="checkbox"
                        checked={prerequisites.includes(n.id)}
                        onChange={(e) =>
                          setPrerequisites(
                            e.target.checked
                              ? [...prerequisites, n.id]
                              : prerequisites.filter((id) => id !== n.id),
                          )
                        }
                      />
                      {n.label}
                    </label>
                  ))}
              </details>
            )}
          </>
        )}
        {error && (
          <p className="course-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {node && !removing && (
            <button
              type="button"
              disabled={busy}
              className="button plan-remove"
              onClick={() => setRemoving(true)}
            >
              Remove topic
            </button>
          )}
          <button className="button" disabled={busy} type="button" onClick={close}>
            Cancel
          </button>
          <button className="button primary" disabled={busy || (!removing && !name.trim())}>
            {removing ? 'Remove' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
