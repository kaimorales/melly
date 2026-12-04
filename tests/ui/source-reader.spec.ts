import { test, expect } from '@playwright/test';

test.beforeEach(async ({page}) => {
  await page.route('**/tests/ui/fixtures/historical-entry.tsx*', route => route.fulfill({contentType:'application/javascript',body:
    "import '/tests/ui/fixtures/source-reader.tsx';"}));
  await page.route('**/src/backend.ts*', route => route.fulfill({contentType:'application/javascript',body:`
    import {readerPreview} from '/src/reader-preview.ts';
    export const nativeApp=false;
    export const backend={async invoke(command,args) {
      if(command==='library_remember') {
        const history=JSON.parse(sessionStorage.getItem('reader-history') || '[]');
        history.push(args);sessionStorage.setItem('reader-history',JSON.stringify(history));return;
      }
      if(command==='wiki_article' && args.path==='Absent') throw new Error('The article is unavailable in this edition');
      if(command==='wiki_article') return {packId:args.packId,path:args.path,title:args.path==='Moon'?'Moon':'Tidal locking',
        sections:[{id:'rotation',heading:'Rotation',paragraphs:['The Moon spins once per orbit.','Its day and its orbit have similar periods.'],
          links:args.path==='Moon'?[]:[{label:'Moon',path:'Moon',fragment:'rotation'},{label:'Absent page',path:'Absent'}],images:[],
          inlineLinks:args.path==='Moon'?[]:[{paragraph:0,start:4,end:8,path:'Moon',fragment:'rotation'}]},
          {id:'observations',heading:'Observations',paragraphs:['Tycho stays visible from Earth.'],links:[]}]};
      return readerPreview(command,args);
    }};
  `}));
  await page.goto('/tests/ui/legacy.html');
});

test('selects real PDF page text and reopens its page from an action',async ({page}) => {
  await expect(page.getByRole('img',{name:/Page 1 of Tracking/})).toBeVisible();
  await page.getByRole('button',{name:'Next page'}).click();
  await expect(page.getByRole('img',{name:/Page 2 of Tracking/})).toBeVisible();
  await page.getByRole('button',{name:'Text',exact:true}).click();
  const paragraph=page.locator('[data-passage-text]').first();
  await paragraph.evaluate(element => {
    const text=element.firstChild!;
    const range=new Range();range.setStart(text,0);range.setEnd(text,13);
    const selection=window.getSelection()!;selection.removeAllRanges();selection.addRange(range);
    element.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
  });
  await page.getByRole('button',{name:'Ask in chat'}).click();
  const captured=JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(captured.ref.locator).toBe('page:2');expect(captured.ref.quote).toBe('Tycho appeare');
  await page.getByRole('button',{name:'Reopen selection'}).click();
  await expect(page.getByRole('img',{name:/Page 2/})).toBeVisible();
  await expect(page.getByRole('button',{name:'Ask in chat'})).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open paper'}).click();
  await expect(page.getByRole('img',{name:/Page 2/})).toBeVisible();
});

test('reading actions are visible on entry and can be chosen before a passage', async ({page}) => {
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open wiki'}).click();
  const tools = page.getByLabel('Reading actions');
  for (const name of ['Ask in chat','Add note','Try it myself','Connections']) {
    await expect(tools.getByRole('button',{name})).toBeVisible();
  }
  await tools.getByRole('button',{name:'Connections'}).click();
  await expect(tools).toContainText('Choose a passage');
  await page.keyboard.press('Escape');
  await expect(tools.getByRole('button',{name:'Connections'})).toBeFocused();
  await expect(page.getByRole('link',{name:'Moon',exact:true})).toBeVisible();
  await tools.getByRole('button',{name:'Add note'}).click();
  await page.getByText('The Moon spins once per orbit.',{exact:true}).click();
  const result = JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(result.action).toBe('Note');
  expect(result.ref).toMatchObject({locator:'rotation', quote:'The Moon spins once per orbit.'});
});

test('a keyboard user can ask about an unselected PDF and choose its exact text', async ({page}) => {
  await page.getByLabel('Reading actions').getByRole('button',{name:'Ask in chat'}).press('Enter');
  const paragraph = page.getByRole('button',{name:/Select passage in/}).first();
  await expect(paragraph).toBeFocused();
  await paragraph.press('Enter');
  const result = JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(result.action).toBe('Ask');
  expect(result.ref.locator).toBe('page:1');
  expect(result.ref.quote.length).toBeGreaterThan(0);
});

test('searches local sources and keeps exact line references for learning actions',async ({page})=>{
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open field notes'}).click();
  await page.getByRole('button',{name:'Find in source'}).click();
  await page.getByRole('textbox',{name:'Find text in this source'}).fill('shadow');
  await page.getByRole('button',{name:'Find',exact:true}).click();
  await page.getByRole('button',{name:/Lines 5–7|lines:5-7/}).first().click();
  await page.getByRole('button',{name:'Add note'}).click();
  const captured=JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(captured.ref).toMatchObject({kind:'file',id:'demo-field-notes',locator:'lines:5-7'});
  expect(captured.ref.quote).toContain('shadow');
});

test('navigates internal article links and goes back to the preceding article',async ({page})=>{
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open wiki'}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking'})).toBeVisible();
  await page.getByRole('link',{name:'Moon',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Moon',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking'})).toBeVisible();
  await page.getByRole('button',{name:'Select passage in Rotation'}).first().focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button',{name:'Try it myself'}).click();
  const captured=JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(captured.action).toBe('Practice');
  expect(captured.ref).toMatchObject({kind:'wiki',id:JSON.stringify(['example','Tidal_locking']),locator:'rotation'});
});

test('selects across the printed text layer and keeps the action bar inside a narrow viewport', async ({page}) => {
  await page.setViewportSize({width: 390, height: 720});
  const lines = page.locator('.reader-pdf-line');
  await expect(lines.nth(1)).toBeVisible();
  const expected = await lines.evaluateAll(nodes => {
    const first = nodes[0].firstChild!, next = nodes[1].firstChild!;
    const range = new Range(); range.setStart(first, 3); range.setEnd(next, 8);
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range);
    nodes[1].dispatchEvent(new PointerEvent('pointerup', {bubbles:true}));
    return first.textContent!.slice(3) + '\n' + next.textContent!.slice(0, 8);
  });
  const bar = page.getByLabel('Selected passage actions');
  await expect(bar).toBeVisible();
  const geometry = await bar.boundingBox();
  expect(geometry!.x + geometry!.width).toBeLessThanOrEqual(390);
  await page.getByRole('button',{name:'Add note'}).click();
  const captured = JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(captured.ref).toMatchObject({kind:'file',locator:'page:1',quote:expected});
});

test('jumps by keyboard, records a source once, and remembers globally opened articles', async ({page}) => {
  const input = page.getByRole('spinbutton',{name:'Go to page'});
  await expect(input).toHaveValue('1'); await input.fill('2'); await input.press('Enter');
  await expect(page.getByRole('img',{name:/Page 2/})).toBeVisible();
  await page.keyboard.press('Control+f');
  await expect(page.getByRole('textbox',{name:'Find text in this source'})).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.getByRole('search')).toHaveCount(0);
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open wiki'}).click();
  await page.getByText('Contents',{exact:true}).click();
  await page.getByRole('button',{name:'Observations',exact:true}).click();
  await expect(page.getByText('Tycho stays visible from Earth.')).toBeVisible();
  const history = await page.evaluate(() => JSON.parse(sessionStorage.getItem('reader-history') || '[]'));
  expect(history).toMatchObject([
    {projectId:'synthetic-project',title:'Tracking lunar craters.pdf', location:{kind:'file',id:'demo-orbit-paper'}},
    {projectId:null,title:'Tidal locking',location:{kind:'wiki',id:JSON.stringify(['example','Tidal_locking'])}},
  ]);
});

test('cycles each matching article occurrence with the keyboard and restores an inline passage', async ({page}) => {
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open wiki'}).click();
  await page.keyboard.press('Control+f');
  const input = page.getByRole('textbox',{name:'Find text in this source'});
  await input.fill('orbit'); await input.press('Enter');
  await expect(page.getByRole('status')).toHaveText('1 of 2');
  await expect(page.locator('mark[data-reader-match-active]')).toHaveText('orbit');
  await input.press('Enter'); await expect(page.getByRole('status')).toHaveText('2 of 2');
  await page.keyboard.press('Shift+F3'); await expect(page.getByRole('status')).toHaveText('1 of 2');
  await input.fill('Moon'); await input.press('Enter');
  await expect(page.getByRole('link',{name:'Moon'}).locator('mark')).toHaveText('Moon');
  await page.getByRole('button',{name:'Add note'}).click();
  await page.getByRole('button',{name:'Reopen selection'}).click();
  await expect(page.getByRole('button',{name:'Try it myself'})).toBeVisible();
});

test('returns from an unavailable offline link without registering a failed read', async ({page}) => {
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await page.getByRole('button',{name:'Open wiki'}).click();
  await page.getByText('Links in this section').click();
  await page.getByRole('button',{name:'Absent page'}).click();
  await expect(page.getByRole('alert')).toContainText('unavailable in this edition');
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking'})).toBeVisible();
  const history = await page.evaluate(() => JSON.parse(sessionStorage.getItem('reader-history') || '[]'));
  expect(history.some((r:{title:string})=>r.title==='Absent page')).toBe(false);
});
