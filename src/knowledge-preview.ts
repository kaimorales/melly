// In-memory learning records for browser preview. The native store owns production assessments.
import type { Assessment, AssessmentUpdate, Concept, ConceptDetail, ConceptEdge, Evidence, LearningState } from './knowledge-api';
import { studyPreview } from './study-preview';
import type { Source } from './types';
import type { StudyNote, StudySource } from './study-types';

type Node = Omit<ConceptDetail,'notes'|'nextEvidence'> & { noteIds: string[]; citationId: string };
type Graph = {nodes: Map<string, Node>; edges: ConceptEdge[]; goal: string | null};
const projects = new Map<string,Graph>();
const key = (s: string) => s.toLowerCase();
const sameEdge = (a:ConceptEdge,b:ConceptEdge) => key(a.from)===key(b.from) && key(a.to)===key(b.to) && a.relation===b.relation;
export function clearKnowledgePreview(id:string) { projects.delete(id); }

function node(g:Graph, name:string, encountered = false) {
  const id = key(name);
  if (!g.nodes.has(id)) {
    const concept:Concept = {name,state:'unexplored',lastAttemptAt:null,dueAt:null};
    g.nodes.set(id, {concept,evidence:[],sources:[],noteIds:[],citationId:crypto.randomUUID()});
  }
  const n = g.nodes.get(id)!;
  if (encountered && n.concept.state==='unexplored') n.concept.state='encountered';
  return n;
}
function neighbors(g:Graph,name:string) {
  const seed = [
    ['Dot product','Attention weights','Query–key dot products supply scores before softmax.'],
    ['Value vectors','Weighted sum','Each attention weight scales a value vector in the sum.'],
    ['Attention weights','Self-attention','Self-attention uses weights to mix token information.'],
    ['Weighted sum','Self-attention','The attention output is a weighted sum of value vectors.'],
  ];
  if(g.nodes.has('self-attention') || !seed.some(([a,b])=>key(a)===key(name)||key(b)===key(name)))return;
  for(const [from,to,reason] of seed) {
    node(g,from);node(g,to);g.edges.push({from,to,reason,relation:'prerequisite',suggested:true});
  }
}
function remember(n:Node, s:StudySource) {
  if(!n.sources.some(old=>old.kind===s.kind && old.id===s.id && old.locator===s.locator && old.quote===s.quote))n.sources.unshift(structuredClone(s));
}
function recompute(n:Node) {
  let state:LearningState='encountered',first:number|null=null;
  const seen=new Set<string>();
  for(const e of [...n.evidence].reverse()) {
    const fresh=!seen.has(e.variant);seen.add(e.variant);
    const score=e.correction?.outcome ?? e.proposal?.outcome ?? e.outcome;
    const reportedGap = e.correction && (score==='partial' || score==='incorrect');
    if(score==='ungraded' || (e.basis==='self' && !e.proposal && !reportedGap))continue;
    if(score!=='correct') {first=null;state='learning';continue;}
    if(e.usedHint) {if(state==='encountered')state='learning';continue;}
    if(first===null) {first=e.at;state='demonstrated';}
    else if(fresh && e.at-first>=86_400_000)state='retained';
  }
  n.concept.state=state;
  n.concept.lastAttemptAt=n.evidence[0]?.at ?? null;
}
export function knowledgePreview<T>(command:string,args:Record<string,unknown>):T {
  const projectId=String(args.projectId);
  if (!projects.has(projectId)) projects.set(projectId,{nodes:new Map(),edges:[],goal:null});
  const g=projects.get(projectId)!;
  const name=String(args.name || '');
  const linkedNotes=(n:Node)=>n.noteIds.flatMap(noteId=>{
    try {return [studyPreview<StudyNote>('study_note',{projectId,noteId},[])];}catch{return [];}
  });
  const summary=(n:Node):Concept=>{
    const due=linkedNotes(n).flatMap(note=>note.dueAt===null ? [] : [note.dueAt]);
    return {...n.concept,dueAt:due.length?Math.min(...due):null};
  };
  const run=()=>{
    switch(command) {
      case 'knowledge_encounter': {
        neighbors(g,name);const n=node(g,name,true);
        if(args.source)remember(n,args.source as StudySource);
        if(args.noteId && !n.noteIds.includes(String(args.noteId)))n.noteIds.push(String(args.noteId));return;
      }
      case 'knowledge_record': {
        const input=args.input as Assessment;
        neighbors(g,input.concept);const n=node(g,input.concept,true);
        const old=n.evidence.find(e=>e.id===input.id);
        if(old){
          if(Object.entries(input).some(([k,v])=>JSON.stringify(v)!==JSON.stringify(old[k as keyof Evidence])))throw new Error('This first attempt was already recorded.');
          return;
        }
        remember(n,input.source);
        n.evidence.unshift({...structuredClone(input),at:Date.now(),revision:null,proposal:null,correction:null});recompute(n);return;
      }
      case 'knowledge_update':{
        const change=args.change as AssessmentUpdate;
        for(const n of g.nodes.values()) {
          const e=n.evidence.find(e=>e.id===args.id);
          if(!e)continue;
          if(change.revision)e.revision=change.revision;
          if(change.proposal)e.proposal=change.proposal;
          if(change.outcome && change.reason)e.correction={outcome:change.outcome,reason:change.reason};
          recompute(n);return;
        }
        throw new Error('Attempt unavailable in this project.');
      }
      case 'knowledge_evidence':{
        const records=g.nodes.get(key(name))?.evidence ?? [];
        const index=records.findIndex(e=>e.id===args.before);
        if(index===-1)throw new Error('Earlier attempts unavailable in this concept.');
        const items=records.slice(index+1,index+31);
        return {items,next:records.length>index+31?items.at(-1)?.id:null};
      }
      case 'knowledge_detail':{
        const n=g.nodes.get(key(name));if(!n)throw new Error('Concept unavailable in this project.');
        return {concept:summary(n),sources:n.sources,notes:linkedNotes(n).map(note=>({id:note.id,title:note.question || note.body.slice(0,160)})),evidence:n.evidence.slice(0,30),nextEvidence:n.evidence.length>30?n.evidence[29].id:null};
      }
      case 'knowledge_map':{
        const focus=key(String(args.focus||'')),query=key(String(args.query||''));
        const neighbors=new Set([focus,...g.edges.filter(e=>key(e.from)===focus || key(e.to)===focus).flatMap(e=>[key(e.from),key(e.to)])]);
        const concepts=[...g.nodes.values()].filter(n=>(!focus || neighbors.has(key(n.concept.name))) && key(n.concept.name).includes(query))
          .map(summary).sort((a,b)=>Number(key(b.name)===focus)-Number(key(a.name)===focus)||Number(b.lastAttemptAt)-Number(a.lastAttemptAt)||a.name.localeCompare(b.name)).slice(0,60);
        const names=new Set(concepts.map(c=>key(c.name)));
        let next;
        if (!focus && !query) {
          const all = [...g.nodes.values()].map(summary);
          const due = all.filter(c=>c.dueAt!==null && c.dueAt<=Date.now()).sort((a,b)=>a.dueAt!-b.dueAt!)[0];
          const learning = all.filter(c=>c.state==='learning').sort((a,b)=>(a.lastAttemptAt ?? 0)-(b.lastAttemptAt ?? 0))[0];
          const reachable = all.find(c=>{
            if(c.state!=='unexplored' && c.state!=='encountered')return false;
            const parents=g.edges.filter(e=>key(e.to)===key(c.name) && e.relation==='prerequisite' && !e.suggested);
            return parents.length>0 && parents.every(e=>['demonstrated','retained'].includes(g.nodes.get(key(e.from))!.concept.state));
          });
          if(due)next={name:due.name,reason:'A linked question is due for review.'};
          else if(learning)next={name:learning.name,reason:'Revisit the reasoning from your last attempts.'};
          else if(reachable)next={name:reachable.name,reason:'You have demonstrated its confirmed prerequisites.'};
        }
        const prerequisites = focus && !query ? g.edges
          .filter(edge => key(edge.to)===focus && edge.relation==='prerequisite' && !edge.suggested)
          .map(edge => edge.from).sort((a,b) => a.localeCompare(b)).slice(0,32) : [];
        return {concepts,next,prerequisites,edges:g.edges.filter(e=>names.has(key(e.from))&&names.has(key(e.to))).slice(0,240)};
      }
      case 'knowledge_connect':case 'knowledge_disconnect':{
        const edge=args.edge as ConceptEdge;
        if(command==='knowledge_connect'){
          if(key(edge.from)===key(edge.to))throw new Error('Choose two different concepts.');
          if(edge.relation==='prerequisite' && !edge.suggested){
            const queue=[key(edge.to)], seen=new Set<string>();
            while(queue.length){
              const next=queue.pop()!;
              if(next===key(edge.from))throw new Error('This prerequisite would create a cycle.');
              if(seen.has(next))continue;
              seen.add(next);
              queue.push(...g.edges.filter(e=>!e.suggested && e.relation==='prerequisite' && key(e.from)===next).map(e=>key(e.to)));
            }
          }
          node(g,edge.from);node(g,edge.to);
        }
        g.edges=g.edges.filter(e=>!sameEdge(e,edge));
        if(command==='knowledge_connect')g.edges.push(structuredClone(edge));
        return;
      }
      case 'knowledge_goal':return g.goal;
      case 'knowledge_set_goal':if(name){neighbors(g,name);node(g,name);}g.goal=name || null;return;
      default:throw new Error('Unknown knowledge map action.');
    }
  };
  return structuredClone(run()) as T;
}

export function previewAttempt(projectId: string, id: string) {
  const graph = projects.get(projectId);
  if (!graph) return;
  for (const node of graph.nodes.values()) {
    const evidence = node.evidence.find(item => item.id === id);
    if (evidence) return evidence;
  }
}
export function revisePreview(projectId: string, id: string, answer: string) {
  const evidence = previewAttempt(projectId,id);
  if (evidence && evidence.firstAnswer !== answer) evidence.revision = answer;
}

export function previewExercise(projectId:string,note:StudyNote) {
  const graph=projects.get(projectId);
  if (!graph || !note.source) return null;
  for (const node of graph.nodes.values()) {
    if (!node.noteIds.includes(note.id)) continue;
    const evidence=node.evidence.find(e=>e.question===note.question && e.source?.kind===note.source!.kind && e.source.id===note.source!.id && e.source.locator===note.source!.locator && e.source.quote===note.source!.quote);
    if(evidence) return {concept:evidence.concept,criterion:evidence.criterion,question:evidence.question,variant:evidence.variant};
  }
  return null;
}

export function previewLearningHistory(project: string, query: string): Source[] {
  const graph = projects.get(project);
  if (!graph) return [];
  const match = (n: Node) => Number(query.toLowerCase().includes(n.concept.name.toLowerCase()));
  return [...graph.nodes.values()].filter(n => n.concept.state !== 'unexplored').sort((a, b) =>
    match(b) - match(a) || (b.concept.lastAttemptAt ?? 0) - (a.concept.lastAttemptAt ?? 0)).slice(0, 3).map(n => ({
      id: 'concept:' + project + ':' + n.citationId, kind: 'concept', title: n.concept.name,
      snippet: n.concept.state + (n.evidence[0] ? ' · ' + n.evidence[0].firstAnswer.slice(0, 200) : ' · No assessed attempt recorded.'),
      chatId:null, messageId:null, url:null,
    }));
}
