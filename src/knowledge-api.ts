import { backend } from './backend';
import type { StudySource } from './study-types';
import { studyChanged } from './study-api';

export type LearningState = 'unexplored' | 'encountered' | 'learning' | 'demonstrated' | 'retained';
export type Outcome = 'correct' | 'partial' | 'incorrect' | 'ungraded';
export type Basis = 'worked' | 'tutor' | 'self';
export type Relation = 'prerequisite' | 'part-of' | 'related' | 'application-of';
export interface Assessment {
  id: string;
  concept: string;
  source: StudySource;
  question: string;
  criterion: string;
  firstAnswer: string;
  usedHint: boolean;
  variant: string;
  outcome: Outcome;
  basis: Basis;
  reason: string;
}
export interface AssessmentUpdate { revision?: string; outcome?: Outcome; reason?: string; proposal?: { outcome: Outcome; reason: string } }
export interface Evidence extends Omit<Assessment, 'source'> {
  challenge?: string | null;
  source?: StudySource | null;
  at: number;
  revision: string | null;
  proposal: { outcome: Outcome; reason: string } | null;
  correction: { outcome: Outcome; reason: string } | null;
}
export interface Concept {
  name: string;
  state: LearningState;
  dueAt: number | null;
  lastAttemptAt: number | null;
}
export interface ConceptEdge {
  from: string;
  to: string;
  relation: Relation;
  reason: string;
  suggested: boolean;
}
export interface Neighborhood { next?: { name: string; reason: string } | null; concepts: Concept[]; edges: ConceptEdge[]; prerequisites: string[] }
export interface ConceptDetail {
  concept: Concept;
  sources: StudySource[];
  notes: { id: string; title: string }[];
  evidence: Evidence[];
  nextEvidence: string | null;
}
function write<T>(projectId: string, command: string, args: Record<string, unknown>) {
  return backend.invoke<T>(command, { projectId, ...args }).then(result => { studyChanged(projectId); return result; });
}
export const knowledge = {
  goal: (projectId: string) => backend.invoke<string | null>('knowledge_goal', {projectId}),
  setGoal: (projectId: string, name: string | null) => write<void>(projectId, 'knowledge_set_goal', {name}),
  map: (projectId: string, focus = '', query = '') => backend.invoke<Neighborhood>('knowledge_map', {projectId, focus, query}),
  evidence: (projectId:string,name:string,before:string) => backend.invoke<{items:Evidence[];next:string|null}>('knowledge_evidence',{projectId,name,before}),
  detail: (projectId: string, name: string) => backend.invoke<ConceptDetail>('knowledge_detail', {projectId, name}),
  encounter: (projectId: string, name: string, source: StudySource | null = null, noteId: string | null = null) => write<void>(projectId, 'knowledge_encounter', {name, source, noteId}),
  record: (projectId: string, input: Assessment) => write<void>(projectId, 'knowledge_record', {input}),
  update: (projectId: string, id: string, change: AssessmentUpdate) => write<void>(projectId, 'knowledge_update', {id, change}),
  connect: (projectId: string, edge: ConceptEdge) => write<void>(projectId, 'knowledge_connect', {edge}),
  disconnect: (projectId: string, edge: ConceptEdge) => write<void>(projectId, 'knowledge_disconnect', {edge}),
};
