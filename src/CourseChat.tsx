import { useEffect, useRef, useState } from 'react';
import { CourseCitation } from './CourseMaterials';
import { providerName } from './SettingsView';
import { TeachingText } from './TeachingText';
import type { CourseChatDetail } from './course-workspace-api';
import { Icon, ProviderIcon } from './icons';
import type { ProviderView } from './types';

export interface AttachedChatImage {
  previewUrl: string;
  mime: string;
  base64: string;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_DIM = 1400;

export async function prepareImageFile(file: File): Promise<AttachedChatImage> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image is larger than 15 MB.');
  }
  if (file.type && !file.type.startsWith('image/')) {
    throw new Error('Choose a PNG, JPEG, or WebP image.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read image.'));
      el.src = objectUrl;
    });
    const rawW = img.naturalWidth || img.width;
    const rawH = img.naturalHeight || img.height;
    if (!rawW || !rawH) {
      throw new Error('Could not read image dimensions.');
    }
    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(rawW, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not prepare image.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.split(',')[1] ?? '';
    if (!base64) {
      throw new Error('Could not encode image.');
    }
    return {
      previewUrl: dataUrl,
      mime: 'image/jpeg',
      base64,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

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
  hasFiles,
  fileOpen,
  onToggleFile,
  activePageLabel,
  onClearActivePage,
  attachedImage,
  onAttachImage,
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
  hasFiles?: boolean;
  fileOpen?: boolean;
  onToggleFile?: () => void;
  activePageLabel?: string | null;
  onClearActivePage?: () => void;
  attachedImage?: AttachedChatImage | null;
  onAttachImage?: (img: AttachedChatImage | null) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachError, setAttachError] = useState('');
  const messages = detail?.messages ?? [];
  const theme =
    typeof document !== 'undefined' ? document.documentElement.dataset.theme || 'light' : 'light';

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, streamingText, streaming, detail?.chat.id]);

  const handleImageFile = async (file: File) => {
    if (!onAttachImage) return;
    setAttachError('');
    try {
      const prepared = await prepareImageFile(file);
      onAttachImage(prepared);
    } catch (e) {
      setAttachError(e instanceof Error ? e.message : String(e));
    }
  };

  const submit = () => {
    if (streaming) return;
    if (!configured) {
      settings();
      return;
    }
    const text = draftPrompt.trim();
    if (!text && !attachedImage) return;
    setAttachError('');
    onSend(text || 'Explain this image.');
  };

  return (
    <section className="course-chat" aria-label="Class chat">
      <div className="course-chat-header">
        <div className="course-chat-title-wrap">
          <h1 className="course-chat-title">{detail?.chat.title || 'New chat'}</h1>
          {detail?.chat.concept && <span className="course-chat-concept">{detail.chat.concept}</span>}
        </div>
        <div className="course-chat-actions">
          {hasFiles && onToggleFile && (
            <button type="button" className="button" aria-pressed={!!fileOpen} onClick={onToggleFile}>
              <Icon name="book" /> {fileOpen ? 'Hide file' : 'Show file'}
            </button>
          )}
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
          {(activePageLabel || attachedImage) && (
            <div className="course-chat-attachments">
              {activePageLabel && (
                <span className="course-attach-chip">
                  <span>Looking at {activePageLabel}</span>
                  {onClearActivePage && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Stop including current page"
                      onClick={onClearActivePage}
                    >
                      <Icon name="close" className="small" />
                    </button>
                  )}
                </span>
              )}
              {attachedImage && (
                <span className="course-attach-chip">
                  <img
                    src={attachedImage.previewUrl}
                    alt="Attached screenshot"
                    className="course-attach-thumb"
                  />
                  <span>Screenshot</span>
                  {onAttachImage && (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label="Remove screenshot"
                      onClick={() => onAttachImage(null)}
                    >
                      <Icon name="close" className="small" />
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
          {attachError && (
            <p className="course-error" role="alert">
              {attachError}
            </p>
          )}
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
            onPaste={(e) => {
              if (!onAttachImage) return;
              const items = Array.from(e.clipboardData?.items ?? []);
              const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
              const file =
                imgItem?.getAsFile() ??
                Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith('image/'));
              if (file) {
                e.preventDefault();
                void handleImageFile(file);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-controls">
            {onAttachImage && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void handleImageFile(file);
                  }}
                />
                <button
                  type="button"
                  className="round-control"
                  title="Attach screenshot or diagram"
                  aria-label="Attach image"
                  disabled={streaming}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Icon name="plus" />
                </button>
              </>
            )}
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
                disabled={!configured || (!draftPrompt.trim() && !attachedImage)}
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
