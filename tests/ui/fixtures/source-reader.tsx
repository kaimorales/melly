import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { SourceReader, wikiTarget, type ReaderTarget, type ReaderReference } from '../../../src/SourceReader';
import '../../../src/styles.css';

function Fixture() {
  const [source, setSource] = useState<ReaderTarget | null>({kind:'file',id:'demo-orbit-paper'});
  const [capture, setCapture] = useState<{action:string; ref:ReaderReference} | null>(null);
  const receive = (action:string) => (ref:ReaderReference) => {
    setCapture({action,ref}); setSource(null);
  };
  return <main style={{display:'flex', flexDirection:'column',height:'100dvh'}}>
    {source ? <SourceReader projectId={source.kind === "wiki" ? "" : "synthetic-project"} source={source} onBack={()=>setSource(null)}
      onAsk={receive('Ask')} onNote={receive('Note')} onPractice={receive('Practice')} onConnections={receive('Connections')} />
      : <div><button onClick={()=>setSource({kind:'file',id:'demo-orbit-paper'})}>Open paper</button>
        <button onClick={()=>setSource({kind:'file',id:'demo-field-notes'})}>Open field notes</button>
        <button onClick={()=>setSource(wikiTarget('example','Tidal_locking','Tidal locking'))}>Open wiki</button>
        {capture && <><output aria-label="Captured source">{JSON.stringify(capture)}</output>
          <button onClick={()=>setSource(capture.ref)}>Reopen selection</button></>}</div>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
