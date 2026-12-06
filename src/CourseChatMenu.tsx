import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Dialog } from './dialogs';
import { type CourseChatSummary } from './course-workspace-api';

/** Floating context/options menu for a course sidebar chat row. */
export function CourseChatMenu({
  chat,
  anchor,
  point,
  onRename,
  onDelete,
  onClose,
}: {
  chat: CourseChatSummary;
  anchor: HTMLElement;
  point?: { x: number; y: number };
  onRename: (chat: CourseChatSummary) => void;
  onDelete: (chat: CourseChatSummary) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [position, setPosition] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    const bounds = anchor.getBoundingClientRect();
    const menu = ref.current!;
    setPosition({
      left: Math.max(8, Math.min(point?.x ?? bounds.right - 8, window.innerWidth - menu.offsetWidth - 8)),
      top: Math.max(8, Math.min(point?.y ?? bounds.top, window.innerHeight - menu.offsetHeight - 8)),
    });
    menu.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }, [anchor, point]);

  useEffect(() => {
    const outside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node) && !anchor.contains(event.target as Node)) {
        close.current();
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close.current();
        anchor.focus();
      }
    };
    const dismiss = () => close.current();
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('resize', dismiss);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      className="menu sidebar-chat-menu"
      style={position}
      role="menu"
      aria-label={'Actions for ' + chat.title}
      data-menu-root
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) {
          onClose();
        }
      }}
      onKeyDown={(event) => {
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];
        if (!controls.length) return;
        const at = controls.indexOf(document.activeElement as HTMLElement);
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? controls.length - 1
              : (at + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length;
        event.preventDefault();
        controls[next]?.focus();
      }}
    >
      <button
        type="button"
        className="menu-item"
        role="menuitem"
        onClick={() => {
          onClose();
          onRename(chat);
        }}
      >
        Rename chat
      </button>
      <button
        type="button"
        className="menu-item danger"
        role="menuitem"
        onClick={() => {
          onClose();
          onDelete(chat);
        }}
      >
        Delete chat
      </button>
    </div>,
    document.body,
  );
}

/** Confirmation dialog before permanently deleting a course chat. */
export function DeleteCourseChatDialog({
  chat,
  onClose,
  onDelete,
}: {
  chat: CourseChatSummary;
  onClose: () => void;
  onDelete: (chat: CourseChatSummary) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  const remove = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await onDelete(chat);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Delete this chat?"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <p>“{chat.title}” and its messages will be permanently removed.</p>
      {error && (
        <div className="dialog-error" role="alert">
          {error}
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="button quiet" disabled={saving} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="button danger" disabled={saving} onClick={() => void remove()}>
          {saving ? 'Deleting…' : 'Delete chat'}
        </button>
      </div>
    </Dialog>
  );
}

/** Modal form dialog for renaming a course chat. */
export function RenameCourseChatDialog({
  chat,
  onClose,
  onRename,
}: {
  chat: CourseChatSummary;
  onClose: () => void;
  onRename: (nextTitle: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(chat.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await onRename(trimmed);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog
      title="Rename chat"
      onClose={() => {
        if (!pending.current) onClose();
      }}
    >
      <form onSubmit={(event) => void submit(event)}>
        <label className="field">
          Chat title
          <input
            data-autofocus
            required
            maxLength={120}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {error && (
          <div className="dialog-error" role="alert">
            {error}
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" className="button quiet" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={!title.trim() || saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
