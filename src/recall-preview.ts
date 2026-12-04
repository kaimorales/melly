import { knowledgePreview, previewAttempt, previewExercise, revisePreview } from './knowledge-preview';
import { studyPreview } from './study-preview';
import type { Assessment } from './knowledge-api';
import type { StudyNote, StudySource, NoteInput, ReviewInput } from './study-types';

export {clearStudyPreview} from './study-preview';

export function previewRecall<T>(command: string, args: Record<string, unknown>, sources: StudySource[]): T {
  if (command === 'study_practice_material') {
    const note=studyPreview<StudyNote>('study_note',args,sources);
    return {note,draft:studyPreview('study_attempt_draft',args,sources),exercise:previewExercise(String(args.projectId),note)} as T;
  }
  if (command === 'study_save_note' && args.afterAttempt) {
    const input = args.input as NoteInput;
    const attempt = previewAttempt(String(args.projectId),String(args.afterAttempt));
    if (!attempt || attempt.question !== input.question || input.source?.id !== attempt.source?.id) throw new Error('This question differs from the saved attempt.');
    const saved = studyPreview<T>(command,{...args,firstDue:attempt.at + 86_400_000},sources);
    knowledgePreview('knowledge_encounter',{projectId:args.projectId,name:attempt.concept,source:attempt.source,noteId:input.id});
    return saved;
  }
  const result = studyPreview<T>(command,args,sources);
  if (command === 'study_save_draft' && args.evidence) {
    const input = args.evidence as Assessment;
    knowledgePreview('knowledge_record', {projectId:args.projectId,input});
    knowledgePreview('knowledge_encounter', {projectId:args.projectId,name:input.concept,source:input.source,noteId:args.noteId});
  }
  if (command === 'study_review') {
    const review = args.input as ReviewInput;
    revisePreview(String(args.projectId),review.id,review.answer);
  }
  return result;
}
