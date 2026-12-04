import { knowledge, type Concept } from './knowledge-api';

export interface StudyPath { steps: Concept[]; limited: boolean }
/** Walk accepted prerequisites on demand. Shared prerequisites appear once. */
export async function studyPath(projectId: string, target: string, signal: AbortSignal): Promise<StudyPath> {
  const seen = new Set<string>();
  const steps: Concept[] = [];
  let limited = false;
  async function visit(name: string) {
    const key = name.toLowerCase();
    if (signal.aborted || seen.has(key)) return;
    if (seen.size === 32) { limited = true; return; }
    seen.add(key);
    const area = await knowledge.map(projectId, name);
    const center = area.concepts.find(item => item.name.toLowerCase() === key);
    if (!center || signal.aborted) return;
    for (const edge of area.edges) {
      if (!edge.suggested && edge.relation === 'prerequisite' && edge.to.toLowerCase() === key) await visit(edge.from);
    }
    steps.push(center);
  }
  await visit(target);
  return { steps, limited };
}
