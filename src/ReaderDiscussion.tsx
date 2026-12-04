import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { ReaderExercise } from './reader-exercise';
import { exerciseRequest } from './tutor-feedback';
import type { ReaderWiki } from './reader-types';
import { ReaderReply, citedPassage } from './ReaderReply';
import { useComposerDraft } from './useComposerDraft';
import type { Outcome } from './knowledge-api';
import type { StudySource } from './study-types';
import type { Chat, Message, Source, StreamUpdate } from './types';

export interface TutorRoute { providerId: string; modelId: string; label: string }
export interface TutorFeedbackRequest {
  prompt: string;
  question: string;
  answer: string;
  onAccept(outcome: Outcome, reason: string): Promise<void>;
  onSuggest?(name:string, reason:string): Promise<void>;
}
interface Props {
  projectId: string;
  source: StudySource;
  route: TutorRoute | null;
  article?: ReaderWiki | null;
  feedback?: TutorFeedbackRequest;
  makeQuestion?: boolean;
  onExercise(exercise:ReaderExercise):void;
  onOpen(source: StudySource): void;
  onConcept(name:string):void;
  onSettings(): void;
  onFull(chat: Chat, source: StudySource): void;
}

function displayQuestion(content:string) {
  if (content === exerciseRequest) return 'Create a new application question for this passage.';
  if (content.startsWith('Assess my first answer against this passage.')) {
    return content.split('Return a JSON object')[0].replace(/^.*?Question: /s,'').trim();
  }
  return content;
}

export function ReaderDiscussion({projectId, source, route, article, feedback, makeQuestion, onExercise, onOpen, onConcept, onSettings, onFull}: Props) {
  const [includeProgress,setIncludeProgress] = useState(false);
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const active = useRef(false);
  const sending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const guidedButton = useRef<HTMLButtonElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const composer = useComposerDraft(chat?.id || null, !!chat, setError);
  const [guidedDraft,setGuidedDraft] = useState<string | null>(() => feedback?.prompt || (makeQuestion ? exerciseRequest : null));
  const text = guidedDraft ?? composer.content;

  const {kind, id:sourceId, title} = source;

  useEffect(() => {
    let disposed = false;
    let release: undefined | (() => void);
    let frame = 0;
    let sequence = 0;
    let currentId = '';
    let delta = '', deltaId = '';
    active.current = true;
    async function reload() {
      const generation = ++sequence;
      const rows = await backend.invoke<Message[]>('messages', {chatId:currentId, before:null});
      if (disposed || generation !== sequence) return;
      setMessages(rows);
      setStreaming(rows.at(-1)?.status === 'streaming');
    }
    const open = async () => {
      const next = await backend.invoke<Chat>('reader_chat', {projectId,kind,sourceId,title});
      if (disposed) return;
      currentId = next.id;
      const unsubscribe = await backend.listen<StreamUpdate>('chat-stream', event => {
        if (disposed || event.chatId !== currentId) return;
        if (event.kind === 'delta') {
          if (deltaId !== event.messageId) { deltaId = event.messageId; delta = ''; }
          delta += event.text;
          if (!frame) frame = requestAnimationFrame(() => {
            frame = 0;
            setMessages(rows => rows.map(row => row.id === deltaId && row.status === 'streaming' && delta.length > row.content.length ? {...row, content:delta} : row));
          });
        }
        if (['done','stopped','error'].includes(event.kind)) {
          if (frame) cancelAnimationFrame(frame);
          frame = 0;
          if (event.text) setError(event.text);
          void reload().catch(reason => { if (!disposed) setError(String(reason)); });
        }
      });
      if (disposed) { unsubscribe(); return; }
      release = unsubscribe;
      await reload();
      if (!disposed) { setChat(next); setReady(true); }
    };
    void open().catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; active.current = false; release?.(); if (frame) cancelAnimationFrame(frame); };
  }, [projectId, kind, sourceId, title]);
  useEffect(() => {
    if (!composer.ready) return;
    (field.current || guidedButton.current)?.focus({preventScroll:true});
  }, [composer.ready, guidedDraft === null]);
  useEffect(() => {
    const pane = transcript.current;
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight;
  }, [messages]);

  const send = async () => {
    const content = text.trim();
    if (!chat || !route || !ready || !composer.ready || !content || streaming || sending.current) return;
    sending.current = true; setStreaming(true); setError('');
    follow.current = true;
    try {
      await composer.flush();
      await backend.invoke('start_chat', {input: {chatId:chat.id,content,providerId:route.providerId,modelId:route.modelId,webSearch:false,folderContext:false,retry:false},
        learning:{passage:source,inReader:true,progress:!!projectId && includeProgress}, draftKey:guidedDraft === null ? chat.id : null});
      if (guidedDraft === null) composer.clear(chat.id);
      else setGuidedDraft(null);
      const rows = await backend.invoke<Message[]>('messages', {chatId:chat.id,before:null});
      if (active.current) {
        // A completed event can beat the admission response on a fast local model.
        setMessages(previous => previous.at(-1)?.id === rows.at(-1)?.id && previous.at(-1)?.status !== 'streaming' && rows.at(-1)?.status === 'streaming' ? previous : rows);
        if (rows.at(-1)?.status !== 'streaming') setStreaming(false);
      }
    } catch (reason) { if (active.current) { setError(String(reason)); setStreaming(false); } }
    finally { sending.current = false; }
  };
  const openCitation = (citation: Source) => {
    const original = citedPassage(citation);
    if (original) onOpen(original);
    else if (citation.kind === 'concept' && projectId && citation.id.split(':')[1] === projectId) onConcept(citation.title);
    else if (citation.kind === 'web') void backend.invoke('open_source', {source:citation}).catch(reason => setError(String(reason)));
  };
  return <div className="reader-discussion">
    {error && <p className="dialog-error" role="alert">{error}</p>}
    <div className="tutor-transcript" ref={transcript} aria-label="Reading conversation" onScroll={e => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; }}>
      {messages.map((message,i) => <div className="tutor-turn" key={message.id}>
        <small>{message.role === 'assistant' ? 'Tutor' : 'You'}</small>
        {message.role === 'assistant' ? <ReaderReply message={message} question={messages[i-1]?.content || ''} source={source}
          projectId={projectId} article={article} feedback={feedback} onExercise={onExercise} onOpen={onOpen} onCitation={openCitation}/>
        : <p>{displayQuestion(message.content)}</p>}
      </div>)}
      {streaming && <small role="status">Receiving reply…</small>}
    </div>
    <form className="tutor-compose" onSubmit={e => {e.preventDefault(); void send();}}>
      {composer.ready && !messages.length && !text && <div className="tutor-prompts">
        {['Explain this simply','Walk me through an example','Teach me one step at a time'].map(label => <button type="button" key={label} className="text-action" onClick={() => { composer.setContent(label + ' using this passage.'); field.current?.focus(); }}>{label}</button>)}
      </div>}
      {guidedDraft !== null ? <div className="tutor-request">
        <strong>{feedback ? 'Feedback on your first answer' : 'A new practice question'}</strong>
        {feedback ? <details><summary>Question and answer to share</summary><p>{feedback.question}</p><blockquote>{feedback.answer}</blockquote></details>
          : <p>The tutor will use this passage to make an unfamiliar example, a hint, and a criterion for checking your answer.</p>}
        <button className="text-action" type="button" onClick={() => setGuidedDraft(null)}>Ask my own question</button>
      </div> : <label className="study-field">Your question<textarea ref={field} rows={3} value={text} disabled={!composer.ready || streaming} maxLength={10000}
        onChange={e => composer.setContent(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {e.preventDefault(); void send();} }} /></label>}
      {projectId && <label className="tutor-history"><input type="checkbox" disabled={streaming} checked={includeProgress} onChange={e => setIncludeProgress(e.target.checked)}/>Include my learning history</label>}
      {route ? <small>{guidedDraft && feedback ? 'Your first answer' : 'Your question'}, this passage, {includeProgress ? 'matching learning history, ' : ''}and the reading conversation go to {route.label} · {route.modelId} when you send.</small>
      : <small>Choose a model in <button type="button" className="text-action" onClick={onSettings}>Settings</button> to ask about this passage.</small>}
      <div className="study-actions">{streaming ? <button type="button" className="button" onClick={() => { if (chat) void backend.invoke('stop_chat',{chatId:chat.id}).catch(reason => setError(String(reason))); }}>Stop reply</button>
      : <button ref={guidedButton} className="button" type="submit" disabled={!ready || !route || !composer.ready || !text.trim()}>{guidedDraft ? feedback ? 'Get tutor feedback' : 'Generate question' : 'Send question'}</button>}
      {chat && <button type="button" className="text-action" onClick={() => { void composer.flush().then(() => onFull(chat,source)).catch(reason => setError(String(reason))); }}>Open full chat</button>}</div>
    </form>
  </div>;
}
