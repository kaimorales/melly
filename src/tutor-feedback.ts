import type { Outcome } from './knowledge-api';
import type { ReaderExercise } from './reader-exercise';

export const exerciseRequest = [
  'Create one unfamiliar application question about the selected passage. Start from a concrete, invented example. Do not give the answer in the question.',
  'Use only ideas supported by the passage. Include a short criterion for checking an answer, one hint, and a concise concept name.',
  'Return a JSON object with string fields question, criterion, hint, concept.',
].join('\n\n');

function object(text: string): Record<string,unknown> | null {
  try {
    // Some models append a Markdown citation after a fenced object.
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end < start || end - start > 12_000) return null;
    const value = JSON.parse(text.slice(start,end+1));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}
function field(data: Record<string,unknown>, key: string, maxBytes: number): string | null {
  const text = data[key];
  if (typeof text !== 'string' || !text.trim() || new TextEncoder().encode(text).length > maxBytes) return null;
  return text.trim();
}
export interface TutorAssessment {outcome:Outcome; reason:string; prerequisite?:{name:string;reason:string}}
export function assessmentProposal(text: string): TutorAssessment | null {
  const data = object(text);
  if (!data) return null;
  const reason = field(data,'reason',2000);
  if (!reason || !['correct','partial','incorrect','ungraded'].includes(String(data.outcome))) return null;
  const result:TutorAssessment = {outcome:data.outcome as Outcome, reason};
  if (data.prerequisite && typeof data.prerequisite === 'object') {
    const pre = data.prerequisite as Record<string,unknown>;
    const name = field(pre,'name',150), relation = field(pre,'reason',1100);
    if (name && !/[\u0000-\u001f\u007f]/.test(name) && relation) result.prerequisite = {name,reason:relation};
  }
  return result;
}
export function suggestedExercise(text: string): ReaderExercise | null {
  const data = object(text);
  if (!data) return null;
  const question = field(data,'question',1400), criterion = field(data,'criterion',1200),
    hint = field(data,'hint',1000), concept = field(data,'concept',150);
  if (!question || !criterion || !hint || !concept || /[\u0000-\u001f\u007f]/.test(concept)) return null;
  // Stable for repeated attempts on the same generated question, including after relaunch.
  let hash = 2166136261;
  for (const character of question.toLocaleLowerCase().replace(/\s+/g,' ')) hash = Math.imul(hash ^ character.codePointAt(0)!,16777619);
  return {question,criterion,hint,concept,variant:'tutor-question:'+(hash >>> 0).toString(16)};
}
