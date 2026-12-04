import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import type { ReaderExercise } from './reader-exercise';
import { assessmentProposal, exerciseRequest, suggestedExercise } from './tutor-feedback';
import { collapseWhitespace, type ReaderWiki } from './reader-types';
import { ArchivedFigure } from './ArchivedFigure';
import { MarkdownAnswer } from './MarkdownAnswer';
import { ResponseReferences } from './ResponseReferences';
import { useComposerDraft } from './useComposerDraft';
import { study, studyChanged } from './study-api';
import type { Outcome } from './knowledge-api';
import type { StudySource } from './study-types';
import type { Chat, Message, Source, StreamUpdate } from './types';

export interface TutorRoute { providerId: string; modelId: string; label: string }
export interface TutorFeedbackRequest {
  prompt: string;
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

function citedPassage(source?: Source): StudySource | null {
  return source?.reading && source.snippet
    ? {...source.reading, title: source.title, quote: source.snippet} : null;
}

function SaveTutorNote({projectId, source, body, question}: {projectId:string; source:StudySource; body:string; question:string}) {
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [id] = useState(() => crypto.randomUUID());
  const save = async () => {
    setPending(true); setError('');
    try {
      await study.save(projectId, {id, source, body, question, expectedVersion:null});
      setSaved(true); studyChanged(projectId);
    } catch (reason) { setError(String(reason)); }
    finally { setPending(false); }
  };
  return <><button className="text-action" disabled={pending || saved} onClick={() => { void save(); }}>{saved ? 'Saved' : question ? 'Save question for review' : 'Save explanation'}</button>
    {error && <p role="alert" className="dialog-error">{error}</p>}</>;
}

export function ReaderDiscussion({projectId, source, route, article, feedback, makeQuestion, onExercise, onOpen, onConcept, onSettings, onFull}: Props) {
  const [includeProgress,setIncludeProgress] = useState(false);
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const [kept,setKept] = useState<string[]>([]);
  const active = useRef(false);
  const sending = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const composer = useComposerDraft(chat?.id || null, !!chat, setError);
  const prefill = useRef(feedback?.prompt || (makeQuestion ? exerciseRequest : undefined));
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
    if (prefill.current) { composer.setContent(prefill.current); prefill.current = undefined; }
    field.current?.focus({preventScroll:true});
  }, [composer.ready]);
  useEffect(() => {
    const pane = transcript.current;
    if (pane && follow.current) pane.scrollTop = pane.scrollHeight;
  }, [messages]);

  const send = async () => {
    const content = composer.content.trim();
    if (!chat || !route || !ready || !composer.ready || !content || streaming || sending.current) return;
    sending.current = true; setStreaming(true); setError('');
    follow.current = true;
    try {
      await composer.flush();
      await backend.invoke('start_chat', {input: {chatId:chat.id,content,providerId:route.providerId,modelId:route.modelId,webSearch:false,folderContext:false,retry:false},
        learning:{passage:source,progress:!!projectId && includeProgress}, draftKey:chat.id});
      composer.clear(chat.id);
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
      {messages.map((message,i) => {
        const question = messages[i - 1]?.role === 'user' ? messages[i-1].content : '';
        const citation = message.sources.map(citedPassage).find(p => p?.id === source.id);
        const verified = citation?.locator === source.locator && collapseWhitespace(citation.quote) === collapseWhitespace(source.quote) && message.status === 'complete';
        const assessment = feedback && verified && question === feedback.prompt ? assessmentProposal(message.content) : null;
        const figures = citation && article ? article.sections.find(section => section.id === citation.locator)?.images : null;
        const generated = verified && question === exerciseRequest ? suggestedExercise(message.content) : null;
        const keep = (key:string, action:() => Promise<void>) => {
          setApplying(true);
          void action().then(() => setKept(ids => [...ids,key])).catch(reason => setError(String(reason))).finally(() => setApplying(false));
        };
        return <div className="tutor-turn" key={message.id}><small>{message.role === 'assistant' ? 'Tutor' : 'You'}</small>
          {message.role === 'assistant' ? <>
            {generated ? <><p>{generated.question}</p><button className="button" onClick={() => onExercise(generated)}>Try this question</button></> : assessment ? <p><strong>{assessment.outcome}</strong> · {assessment.reason}</p> : <MarkdownAnswer text={message.content} status={message.status} sources={message.sources} onSource={openCitation}/>}
            {figures?.length && citation && article && message.status === 'complete' ? <details className="tutor-answer-figures" open={/\b(figure|diagram|image|illustration)s?\b/i.test(question) || undefined}>
              <summary>Figures from the cited section</summary>{figures.slice(0,4).map(image => <ArchivedFigure key={image.path} packId={article.packId} image={image} onOpenSource={() => onOpen(citation)}/>)}
            </details> : null}
            {message.status === 'complete' && <ResponseReferences sources={message.sources} onSource={openCitation}/>}
            {assessment && projectId && <button className="text-action" disabled={applying || kept.includes(message.id)} onClick={() => keep(message.id, () => feedback!.onAccept(assessment.outcome, assessment.reason))}>{kept.includes(message.id) ? 'Feedback kept' : 'Keep tutor feedback'}</button>}
            {assessment?.prerequisite && feedback?.onSuggest && <div className="study-hint"><strong>Suggested prerequisite · {assessment.prerequisite.name}</strong><p>{assessment.prerequisite.reason}</p>
              <button className="text-action" disabled={applying || kept.includes(message.id+'-edge')} onClick={() => keep(message.id+'-edge',() => feedback.onSuggest!(assessment.prerequisite!.name,assessment.prerequisite!.reason))}>
                {kept.includes(message.id+'-edge') ? 'Added to map suggestions' : 'Suggest on map'}</button></div>}
            {projectId && message.status === 'complete' && citation && <div className="tutor-save">
              <SaveTutorNote projectId={projectId} source={citation} body={assessment?.reason || message.content} question=""/>
              {question && !assessment && <SaveTutorNote projectId={projectId} source={citation} body={message.content} question={question}/>}
            </div>}
          </> : <p>{message.content}</p>}
        </div>;
      })}
      {streaming && <small role="status">Receiving reply…</small>}
    </div>
    <form className="tutor-compose" onSubmit={e => {e.preventDefault(); void send();}}>
      {composer.ready && !messages.length && !composer.content && <div className="tutor-prompts">
        {['Explain this simply','Walk me through an example','Teach me one step at a time'].map(label => <button type="button" key={label} className="text-action" onClick={() => { composer.setContent(label + ' using this passage.'); field.current?.focus(); }}>{label}</button>)}
      </div>}
      <label className="study-field">Your question<textarea ref={field} rows={3} value={composer.content} disabled={!composer.ready || streaming} maxLength={10000}
        onChange={e => composer.setContent(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {e.preventDefault(); void send();} }} /></label>
      {projectId && <label className="tutor-history"><input type="checkbox" disabled={streaming} checked={includeProgress} onChange={e => setIncludeProgress(e.target.checked)}/>Include my learning history</label>}
      {route ? <small>Your question, this passage, {includeProgress ? 'matching learning history, ' : ''}and the reading conversation go to {route.label} · {route.modelId} when you send.</small>
      : <small>Choose a model in <button type="button" className="text-action" onClick={onSettings}>Settings</button> to ask about this passage.</small>}
      <div className="study-actions">{streaming ? <button type="button" className="button" onClick={() => { if (chat) void backend.invoke('stop_chat',{chatId:chat.id}).catch(reason => setError(String(reason))); }}>Stop reply</button>
      : <button className="button" type="submit" disabled={!ready || !route || !composer.ready || !composer.content.trim()}>Send question</button>}
      {chat && <button type="button" className="text-action" onClick={() => { void composer.flush().then(() => onFull(chat,source)).catch(reason => setError(String(reason))); }}>Open full chat</button>}</div>
    </form>
  </div>;
}
