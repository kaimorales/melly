// In-memory records for the explicitly synthetic browser preview. Native always invokes Rust.
import type { AnnotationRegion, AttemptDraft, NoteCursor, NoteInput, NoteSummary, Review, ReviewInput, StudyNote, StudySource } from './study-types';

interface FixtureNote extends StudyNote { interval: number; history: Review[]; draft: AttemptDraft | null }
const projects = new Map<string,Map<string,FixtureNote>>();
const removed = new Map<string,Set<string>>();
const day = 86_400_000;
const summarize = (n: StudyNote): NoteSummary => ({
  id:n.id, body:n.body.slice(0,320), question:n.question, title:n.title,
  updatedAt:n.updatedAt, dueAt:n.dueAt, version:n.version,
});
const detail = (n: StudyNote): StudyNote => ({...summarize(n), body:n.body, source:structuredClone(n.source), links:structuredClone(n.links)});
const samePlace = (a: StudySource,b: StudySource) => a.kind===b.kind && a.id===b.id && a.locator===b.locator;
const samePassage = (a: StudySource,b: StudySource) => samePlace(a,b) && a.quote===b.quote;

export function clearStudyPreview(projectId: string) { projects.delete(projectId); removed.delete(projectId); }

export function studyPreview<T = unknown>(command: string, args: Record<string,unknown>, filePassages: StudySource[] = []): T {
  const projectId=String(args.projectId??'');
  if (!projectId) throw new Error('Choose a project first.');
  let bucket=projects.get(projectId);
  if (!bucket) { bucket=new Map(); projects.set(projectId,bucket); }
  const notes=bucket;
  const get = (id: unknown): FixtureNote => {
    const n=notes.get(String(id));
    if (!n) throw new Error('Note unavailable in this project.');
    return n;
  };
  const list=()=>[...notes.values()].sort((a,b)=>b.updatedAt-a.updatedAt || b.id.localeCompare(a.id));
  const run = (): unknown => {
    switch (command) {
      case 'study_export_markdown': throw new Error('Open the desktop app to export notes to a Markdown file.');
      case 'study_notes': {
        const query=String(args.queryText??'').trim().toLocaleLowerCase();
        const before=args.before as NoteCursor | null;
        const rows=list().filter(n => (!before || n.updatedAt<before.updatedAt || (n.updatedAt===before.updatedAt && n.id<before.id))
            && (!query || [n.body,n.question,n.title,n.source?.quote].join(' ').toLocaleLowerCase().includes(query)));
        const items=rows.slice(0,40).map(summarize), last=items.at(-1);
        return {items,next:rows.length>40 && last ? {id:last.id,updatedAt:last.updatedAt} : null};
      }
      case 'study_note':return detail(get(args.noteId));
      case 'study_save_note': {
        const input=args.input as NoteInput;
        const old=notes.get(input.id);
        const body=input.body.trim(), question=input.question.trim();
        if (!body && !question) throw new Error('Write a note or a question first.');
        if (old) {
          if (old.body===body && old.question===question) return detail(old);
          if (old.version!==input.expectedVersion) throw new Error('This note changed. Reopen it before saving.');
          if(old.question!==question){old.dueAt=question?Date.now():null;old.interval=0;old.draft=null;}
          Object.assign(old,{body,question,updatedAt:Math.max(Date.now(),old.updatedAt+1),version:old.version+1});
          return detail(old);
        }
        if(input.expectedVersion!==null || removed.get(projectId)?.has(input.id))throw new Error('The note has been removed.');
        const now=Date.now();
        const newNote:FixtureNote={id:input.id,body,question,title:input.source?.title ?? 'Project note',source:structuredClone(input.source),links:[],
          updatedAt:now,version:1,dueAt:question?Number(args.firstDue ?? now):null,interval:0,history:[],draft:null};
        notes.set(input.id,newNote); return detail(newNote);
      }
      case 'study_delete_note':{
        const n=get(args.noteId);if(n.version!==args.version)throw new Error('This note changed.');
        if(!removed.has(projectId))removed.set(projectId,new Set());
        removed.get(projectId)!.add(n.id);notes.delete(n.id);return;
      }
      case 'study_suggestions':{
        const n=get(args.noteId);
        const terms=String(args.queryText||[n.body,n.question,n.source?.quote].join(' ')).toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w=>w.length>2).slice(0,16);
        const pool=[...filePassages,...list().flatMap(i=>[i.source,...i.links])].filter((s): s is StudySource => s?.kind==='file');
        const scored=pool.map(s=>({s,score:terms.reduce((acc,w)=>acc+Number((s.title+' '+s.quote).toLocaleLowerCase().includes(w)),0)}))
          .filter(x=>x.score>0 && (!n.source || !samePlace(n.source,x.s)) && !n.links.some(l=>samePassage(x.s,l))).sort((a,b)=>b.score-a.score);
        const result:StudySource[]=[];
        for(const {s} of scored)if(!result.some(l=>samePassage(l,s)))result.push(s);
        return structuredClone(result.slice(0,5));
      }
      case 'study_link':case 'study_unlink': {
        const n=get(args.noteId),target=args.target as StudySource;
        if(command==='study_unlink')n.links=n.links.filter(l=>!samePassage(l,target));
        else if(!n.links.some(l=>samePassage(l,target)))n.links.push(structuredClone(target));return;
      }
      case 'study_annotations': {
        const region=args.region as AnnotationRegion;
        const offset=Number(args.offset);
        const items=list().flatMap(n => [n.source,...n.links].flatMap(s => {
          if (!s || s.kind!==args.kind || s.id!==args.sourceId) return [];
          if (region.kind==='page' && s.locator!=='page:'+region.page) return [];
          if (region.kind==='lines') {
            const match=/^lines:(\d+)-(\d+)$/.exec(s.locator);
            if (!match || Number(match[1])>region.last || Number(match[2])<region.first) return [];
          }
          return [{noteId:n.id,label:(n.body || n.question).slice(0,160),locator:s.locator,quote:s.quote}];
        }));
        return {items:items.slice(offset,offset+20),next:items.length>offset+20 ? offset+20 : null};
      }
      case 'study_backlinks':{
        const src=args.source as StudySource;
        return list().filter(n=>[n.source,...n.links].some(s=>s && samePlace(s,src) && (!src.quote || s.quote.includes(src.quote) || src.quote.includes(s.quote)))).slice(0,40).map(summarize);
      }
      case 'study_due':return list().filter(n=>n.dueAt!==null && n.dueAt<=Date.now()).sort((a,b)=>Number(a.dueAt)-Number(b.dueAt)).slice(0,100)
        .map(({id,question,version,dueAt})=>({id,question,version,dueAt}));
      case 'study_attempt_draft':return structuredClone(get(args.noteId).draft);
      case 'study_save_draft':{
        const n=get(args.noteId);if(n.version!==args.version)throw new Error('This question changed.');
        n.draft=structuredClone(args.draft as AttemptDraft);return;
      }
      case 'study_review':{
        const n=get(args.noteId),review=args.input as ReviewInput;
        if(n.history.some(r=>r.id===review.id))return detail(n);
        if(n.version!==review.expectedVersion)throw new Error('This question changed.');
        const interval={again:600000,hard:Math.max(day,n.interval*1.2),good:Math.max(2*day,n.interval*2),easy:Math.max(4*day,n.interval*3)}[review.rating];
        const context=n.draft?.context;
        n.interval=Math.min(365*day,interval);n.dueAt=Date.now()+n.interval;n.version++;n.updatedAt=Date.now();n.draft=null;
        n.history.unshift({...review,context,question:n.question,reviewedAt:n.updatedAt,nextDueAt:n.dueAt});return detail(n);
      }
      case 'study_history':return structuredClone(get(args.noteId).history.slice(0,30));
      default:throw new Error('Unsupported study preview operation.');
    }
  };
  return run() as T;
}
