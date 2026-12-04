import { useState } from 'react';
import { MarkdownAnswer } from './MarkdownAnswer';
import { ResponseReferences } from './ResponseReferences';
import { ArchivedFigure } from './ArchivedFigure';
import type { ReaderExercise } from './reader-exercise';
import { collapseWhitespace, type ReaderWiki } from './reader-types';
import type { TutorFeedbackRequest } from './ReaderDiscussion';
import { assessmentProposal, exerciseRequest, suggestedExercise } from './tutor-feedback';
import { study, studyChanged } from './study-api';
import type { StudySource } from './study-types';
import type { Message, Source } from './types';

export function citedPassage(source?: Source): StudySource | null {
  return source?.reading && source.snippet
    ? {...source.reading, title:source.title, quote:source.snippet} : null;
}

// A stable, namespaced UUID makes saving the same reply idempotent after relaunch.
async function savedReplyId(messageId:string, kind:string) {
  const name = new TextEncoder().encode(`melly/tutor/${kind}/${messageId}`);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256',name)).slice(0,16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(b => b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

function SaveTutorNote({projectId, messageId, source, body, question}: {
  projectId:string; messageId:string; source:StudySource; body:string; question:string;
}) {
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setPending(true); setError('');
    try {
      const id = await savedReplyId(messageId,question ? 'recall' : 'note');
      await study.save(projectId, {id, source, body, question, expectedVersion:null});
      setSaved(true); studyChanged(projectId);
    } catch (reason) { setError(String(reason)); }
    finally { setPending(false); }
  };
  return <>
    <button className="text-action" disabled={pending || saved} onClick={() => { void save(); }}>
      {saved ? 'Saved' : question ? 'Save question for review' : 'Save explanation'}
    </button>
    {error && <p role="alert" className="dialog-error">{error}</p>}
  </>;
}

interface ReplyProps {
  message:Message;
  question:string;
  source:StudySource;
  projectId:string;
  article?:ReaderWiki | null;
  feedback?:TutorFeedbackRequest;
  onExercise(exercise:ReaderExercise):void;
  onOpen(source:StudySource):void;
  onCitation(source:Source):void;
}

export function ReaderReply({message,question,source,projectId,article,feedback,onExercise,onOpen,onCitation}:ReplyProps) {
  const [busy,setBusy] = useState(false);
  const [kept,setKept] = useState({feedback:false,prerequisite:false});
  const [error,setError] = useState('');
  const complete = message.status === 'complete';
  const citation = message.sources.map(citedPassage).find(p => p?.id === source.id);
  const verified = complete && citation?.locator === source.locator && collapseWhitespace(citation.quote) === collapseWhitespace(source.quote);
  const figures = citation && article ? article.sections.find(section => section.id === citation.locator)?.images : null;
  const assessment = feedback && verified && question === feedback.prompt ? assessmentProposal(message.content) : null;
  const generated = verified && question === exerciseRequest ? suggestedExercise(message.content) : null;
  const prerequisite = assessment?.prerequisite;

  async function keep(key:keyof typeof kept, action:() => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); setKept(previous => ({...previous,[key]:true})); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <>
    {generated ? <><p>{generated.question}</p><button className="button" onClick={() => onExercise(generated)}>Try this question</button></> :
      assessment ? <p><strong>{assessment.outcome}</strong> · {assessment.reason}</p> :
      <MarkdownAnswer text={message.content} status={message.status} sources={message.sources} onSource={onCitation}/>}
    {figures?.length && citation && article && complete ? <details className="tutor-answer-figures" open={/\b(figure|diagram|image|illustration)s?\b/i.test(question) || undefined}>
      <summary>Figures from the cited section</summary>
      {figures.slice(0,4).map(image => <ArchivedFigure key={image.path} packId={article.packId} image={image} onOpenSource={() => onOpen(citation)}/>)}
    </details> : null}
    {complete && <ResponseReferences sources={message.sources} onSource={onCitation}/>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    {assessment && feedback && projectId && <button className="text-action" disabled={busy || kept.feedback}
      onClick={() => { void keep('feedback',() => feedback.onAccept(assessment.outcome,assessment.reason)); }}>
      {kept.feedback ? 'Feedback kept' : 'Keep tutor feedback'}
    </button>}
    {prerequisite && feedback?.onSuggest && <div className="study-hint">
      <strong>Suggested prerequisite · {prerequisite.name}</strong><p>{prerequisite.reason}</p>
      <button className="text-action" disabled={busy || kept.prerequisite}
        onClick={() => { void keep('prerequisite',() => feedback.onSuggest!(prerequisite.name,prerequisite.reason)); }}>
        {kept.prerequisite ? 'Added to map suggestions' : 'Suggest on map'}
      </button>
    </div>}
    {projectId && complete && citation && <div className="tutor-save">
      <SaveTutorNote projectId={projectId} messageId={message.id} source={citation} body={assessment?.reason || generated?.question || message.content} question=""/>
      {question && !assessment && <SaveTutorNote projectId={projectId} messageId={message.id} source={citation}
        body={generated?.criterion || message.content} question={generated?.question || question}/>}
    </div>}
  </>;
}
