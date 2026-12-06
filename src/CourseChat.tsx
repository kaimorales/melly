import { useEffect, useRef } from 'react';
import { CourseCitation } from './CourseMaterials';
import { providerName } from './SettingsView';
import { TeachingText } from './TeachingText';
import type { CourseChatDetail } from './course-workspace-api';
import { Icon, ProviderIcon } from './icons';
import type { ProviderView } from './types';

export function CourseChat({
  projectId,
  courseTitle,
  detail,
  draftPrompt,
  onDraftChange,
  streamingText,
  streaming,
  configured,
  provider,
  modelId,
  onSend,
  onStop,
  onQuizMe,
  onNewChat,
  settings,
  error,
}: {
  projectId: string;
  courseTitle: string;
  detail: CourseChatDetail | null;
  draftPrompt: string;
  onDraftChange: (v: string) => void;
  streamingText: string;
  streaming: boolean;
  configured: boolean;
  provider?: ProviderView;
  modelId: string;
  onSend: (text: string) => void;
  onStop: () => void;
  onQuizMe: () => void;
  onNewChat: () => void;
  settings: () => void;
  error?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const messages = detail?.messages ?? [];
  const theme =
    typeof document !== 'undefined' ? document.documentElement.dataset.theme || 'light' : 'light';

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, streaming, detail?.chat.id]);

  const submit = () => {
    if (streaming) return;
    if (!configured) {
      settings();
      return;
    }
    const text = draftPrompt.trim();
    if (!text) return;
    onSend(text);
  };

  return (
    <section className="course-chat" aria-label="Class chat">
      <div className="course-chat-header">
        <div className="course-chat-title-wrap">
          <h1 className="course-chat-title">{detail?.chat.title || 'New chat'}</h1>
          {detail?.chat.concept && <span className="course-chat-concept">{detail.chat.concept}</span>}
        </div>
        <div className="course-chat-actions">
          <button
            type="button"
            className="button"
            disabled={streaming || !configured || !detail}
            onClick={onQuizMe}
          >
            <Icon name="check" /> Quiz me
          </button>
          <button type="button" className="button quiet" disabled={streaming} onClick={onNewChat}>
            <Icon name="edit" /> New chat
          </button>
        </div>
      </div>

      <div ref={scrollRef} className="course-chat-messages">
        <div className="course-chat-thread">
          {messages.length === 0 && !streaming ? (
            <div className="course-chat-empty">
              <p>
                Ask anything in {courseTitle}, work through a concept step by step, or explore your class
                files.
              </p>
            </div>
          ) : (
            messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="user-message course-chat-user">
                  {m.content}
                </div>
              ) : (
                <article key={m.id} className="assistant course-chat-assistant">
                  <TeachingText text={m.content} />
                  {m.sources.length > 0 && (
                    <div className="course-references">
                      {m.sources.map((s, i) => (
                        <CourseCitation key={s.id + s.locator + i} projectId={projectId} source={s} />
                      ))}
                    </div>
                  )}
                </article>
              ),
            )
          )}

          {streaming && (
            <article className="assistant course-chat-assistant" aria-live="polite">
              {streamingText ? (
                <TeachingText text={streamingText} />
              ) : (
                <span className="course-chat-thinking">Thinking…</span>
              )}
            </article>
          )}

          {error && (
            <p className="course-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>

      <div className="course-chat-composer-area">
        <form
          className="composer course-chat-composer"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <label htmlFor="course-chat-input" className="course-sr">
            Message Melly
          </label>
          <textarea
            id="course-chat-input"
            rows={2}
            maxLength={4000}
            placeholder={
              configured
                ? `Message ${courseTitle}…`
                : 'Choose a study tutor in Settings to start chatting…'
            }
            value={draftPrompt}
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-controls">
            <button
              type="button"
              className="course-tutor-pill"
              onClick={settings}
              title={
                provider
                  ? providerName(provider) + (modelId ? ' · ' + modelId : '')
                  : 'Choose a study tutor in Settings'
              }
              aria-label="Choose study tutor"
            >
              {provider && <ProviderIcon id={provider.id} theme={theme} small />}
              <span>{provider ? providerName(provider) : 'Choose tutor'}</span>
              <Icon name="down" />
            </button>

            {streaming ? (
              <button
                type="button"
                className="round-control stop"
                onClick={onStop}
                title="Stop response"
                aria-label="Stop response"
              >
                <span className="stop-square" />
              </button>
            ) : (
              <button
                type="submit"
                className="round-control send"
                disabled={!configured || !draftPrompt.trim()}
                title="Send message"
                aria-label="Send message"
              >
                <Icon name="up" />
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}
