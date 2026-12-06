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
    if (!provider || !modelId) throw new Error('Choose a study tutor in Settings first.');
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
      <Dialog title={'Share with ' + provider.name + '?'} onClose={() => reply(false)}>
        <p>
          To help with this class, Melly will send your question, relevant excerpts from your files, and your
          answers to {provider.name}.
        </p>
        <details className="course-consent-details">
          <summary>Connection details</summary>
          <p className="course-endpoint">
            {provider.name} · {modelId}
          </p>
          <p className="course-endpoint">{provider.connection.baseUrl}</p>
          <p className="course-endpoint">Your provider’s usual account limits or billing apply.</p>
        </details>
        <div className="dialog-actions">
          <button className="button" onClick={() => reply(false)}>
            Not now
          </button>
          <button className="button primary" onClick={() => reply(true)}>
            Continue
          </button>
        </div>
      </Dialog>
    ) : null;
  return { request, pending, cancel, dialog };
}
