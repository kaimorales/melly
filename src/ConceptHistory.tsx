import { useRef, useState } from 'react';
import { ConceptEvidence } from './ConceptEvidence';
import { knowledge, type ConceptDetail, type Evidence } from './knowledge-api';
import type { StudySource } from './study-types';

interface Props { projectId:string; detail:ConceptDetail; onRead:(source:StudySource)=>void }
export function ConceptHistory({ projectId, detail, onRead }: Props) {
  const [older,setOlder]=useState<{items:Evidence[];next:string|null}|null>(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const pending=useRef(false);
  const next=older ? older.next : detail.nextEvidence;
  async function more() {
    if(!next || pending.current)return;
    pending.current=true;setLoading(true);setError('');
    try {
      const page=await knowledge.evidence(projectId,detail.concept.name,next);
      setOlder(previous=>({items:[...(previous?.items ?? []),...page.items],next:page.next}));
    } catch(reason){setError(String(reason));}
    finally{pending.current=false;setLoading(false);}
  }
  const evidence=[...detail.evidence,...(older?.items ?? [])];
  return <section className="study-block"><h3>Learning evidence</h3>
    {evidence.map(item=><ConceptEvidence key={item.id} projectId={projectId} item={item} onRead={onRead}/>)}
    {!evidence.length && <p className="study-muted">No attempts recorded yet.</p>}
    {error && <p className="dialog-error" role="alert">{error}</p>}
    {next && <button className="text-action" disabled={loading} onClick={()=>void more()}>{loading ? 'Loading…' : 'Earlier attempts'}</button>}
  </section>;
}
