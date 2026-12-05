import { useCallback, useEffect, useRef, useState } from 'react';
import { Dialog } from './dialogs';
import { courseTutor } from './course-tutor-api';
import { isLocalTutor } from './course-api';
import type { ProviderView } from './types';

type Params = {
  courseId: string;
  providerId: string;
  modelId: string;
  requestId: string;
  allowRemote: boolean;
  approvedBaseUrl?: string;
};
export type TutorRequest = <T>(operation: (params: Params) => Promise<T>) => Promise<T>;

export function useCourseTutor(courseId: string, provider: ProviderView | undefined, modelId: string) {
  const [pending, setPending] = useState(false);
  const [consent, setConsent] = useState(false);
  const id = useRef('');
  const decision = useRef<((allow: boolean) => void) | null>(null);
  const approved = useRef('');
  const alive = useRef(true);
  const key = JSON.stringify([courseId, provider?.id, provider?.connection.baseUrl, modelId]);
  const cancel = useCallback(() => {
    if (decision.current) decision.current(false);
    if (id.current) void courseTutor.cancel(id.current).catch(() => {});
  }, []);
  useEffect(() => {
    alive.current = true;
    approved.current = '';
    return () => {
      alive.current = false;
      cancel();
    };
  }, [key, cancel]);
  const reply = (yes: boolean) => {
    decision.current?.(yes);
    decision.current = null;
    setConsent(false);
  };
  const request: TutorRequest = async (operation) => {
    if (!provider || !modelId) throw new Error('Choose a lesson tutor in Settings first.');
    if (id.current || decision.current) throw new Error('A tutor request is already in progress.');
    const remote = !isLocalTutor(provider);
    if (remote && approved.current !== key) {
      const yes = await new Promise<boolean>((resolve) => {
        decision.current = resolve;
        setConsent(true);
      });
      decision.current = null;
      if (!yes || !alive.current) throw new Error('Request cancelled before sending.');
      approved.current = key;
    }
    const requestId = crypto.randomUUID();
    id.current = requestId;
    setPending(true);
    try {
      return await operation({
        courseId,
        providerId: provider.id,
        modelId,
        allowRemote: remote,
        approvedBaseUrl: remote ? provider.connection.baseUrl : undefined,
        requestId,
      });
    } finally {
      if (id.current === requestId) {
        id.current = '';
        if (alive.current) setPending(false);
      }
    }
  };
  const dialog =
    consent && provider ? (
      <Dialog title="Use a remote tutor?" onClose={() => reply(false)}>
        <p>
          <strong>
            {provider.name} · {modelId}
          </strong>
        </p>
        <p>
          Melly may send your course title, goal, exam date, study time, selected excerpts, recent reading or lesson
          exchanges, and the answers you submit to this connection. Your provider’s usual billing applies.
        </p>
        <p className="course-endpoint">{provider.connection.baseUrl}</p>
        <div className="dialog-actions">
          <button className="button" onClick={() => reply(false)}>
            Cancel
          </button>
          <button className="button primary" onClick={() => reply(true)}>
            Allow for this session
          </button>
        </div>
      </Dialog>
    ) : null;
  return { request, pending, cancel, dialog };
}
