import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { MarkdownAnswer } from '../../../src/MarkdownAnswer';
import type { Source } from '../../../src/types';
import '../../../src/styles.css';

const id = 'read:1234567890abcd1234567890';
const source: Source = {
  id, kind:'reading', title:'Moon', url:null, chatId:null, messageId:null, snippet:'Two positions.',
  reading:{kind:'wiki',id:JSON.stringify(['night-sky','Moon']),locator:'Motion'},
  figures:[{number:1,caption:'Two viewpoints.'}],
};

function Fixture() {
  const [opened, setOpened] = useState<Source | null>(null);
  return <main>
    <MarkdownAnswer status="complete" text={`![Model supplied text](melly-figure:${id}/1)

![Unlisted](melly-figure:${id}/2)

![Untrusted](https://untrusted.invalid/image.png)`} sources={[source]} onSource={setOpened} />
    {opened && <output aria-label="Opened passage">{opened.title} · {opened.reading?.locator}</output>}
  </main>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
