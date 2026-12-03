import { test, expect } from '@playwright/test';

test.beforeEach(async ({page}) => {
  await page.route('**/src/main.tsx*', route => route.fulfill({contentType:'application/javascript',body:
    "import '/tests/ui/fixtures/source-reader.tsx';"}));
  await page.route('**/src/backend.ts*', route => route.fulfill({contentType:'application/javascript',body:`
    import {readerPreview} from '/src/reader-preview.ts';
    export const nativeApp=false;
    export const backend={async invoke(command,args) {
      if(command==='wiki_article') return {packId:args.packId,path:args.path,title:args.path==='Moon'?'Moon':'Tidal locking',
        sections:[{id:'rotation',heading:'Rotation',paragraphs:['The Moon spins once per orbit.'],
          links:args.path==='Moon'?[]:[{label:'Moon',path:'Moon',fragment:'rotation'}],images:[]}]};
      return readerPreview(command,args);
    }};
  `}));
  await page.goto('/');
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
  await page.getByText('Links in this section').click();
  await page.getByRole('button',{name:'Moon',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Moon',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking'})).toBeVisible();
  await page.getByText('The Moon spins once per orbit.').click();
  await page.getByRole('button',{name:'Try it myself'}).click();
  const captured=JSON.parse((await page.getByLabel('Captured source').textContent())!);
  expect(captured.action).toBe('Practice');
  expect(captured.ref).toMatchObject({kind:'wiki',id:JSON.stringify(['example','Tidal_locking']),locator:'rotation'});
});
