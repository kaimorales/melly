import { knowledgePreview, revisePreview } from './knowledge-preview';
import { studyPreview } from './study-preview';
import type { Assessment } from './knowledge-api';
import type { StudySource, ReviewInput } from './study-types';

export {clearStudyPreview} from './study-preview';

export function previewRecall<T>(command: string, args: Record<string, unknown>, sources: StudySource[]): T {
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
