import { expect, test, type Page } from '@playwright/test';

async function openCatalog(page: Page) {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Open learning library'}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs', exact:true}).click();
}

const topicPackId = 'fbd2eee1-73e5-49e1-ad88-7529a2339194';

async function stubCatalog(page: Page, commands: string) {
  await page.route('**/src/wiki-preview.ts*', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const marker = 'switch (command) {';
    expect(source).toContain(marker);
    await route.fulfill({response, body:source.replace(marker, commands + marker)});
  });
}

test('a library search can find a subject, inspect its pack and read a downloaded article offline', async ({page, context}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('searchbox', {name:'Search library'}).fill('Astronomy');
  await page.getByRole('button', {name:'Find a Wikipedia pack'}).click();
  const search = page.getByRole('searchbox', {name:'Find a Wikipedia pack'});
  await expect(search).toHaveValue('Astronomy');
  await expect(search).toBeFocused();
  const inspect = page.getByRole('button', {name:/^Inspect Astronomy/});
  await expect(inspect).toBeVisible();
  await search.fill('unavailable subject zzz');
  await expect(inspect).toHaveCount(0);
  await expect(page.getByRole('button', {name:/^Download [0-9]/})).toHaveCount(0);
  await search.fill('Astronomy');
  await inspect.click();
  const detail = page.getByRole('region', {name:/^Astronomy/});
  await expect(detail).toContainText('2 archive entries');
  await detail.getByRole('button', {name:/^Download /}).click();
  await detail.getByRole('button', {name:'Browse', exact:true}).click();
  await context.setOffline(true);
  const lookup = page.getByRole('searchbox', {name:'Search offline articles'});
  await expect(page.getByRole('button', {name:'Moon', exact:true})).toBeVisible();
  await lookup.fill('Tidal');
  await page.getByRole('button', {name:/^Tidal locking/}).click();
  await expect(page.getByRole('heading', {name:'Tidal locking', exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Back', exact:true}).click();
  await expect(lookup).toHaveValue('Tidal');
  await page.getByRole('button', {name:'Back', exact:true}).click();
  await expect(search).toHaveValue('Astronomy');
  await expect(detail.getByRole('button', {name:'Browse', exact:true})).toBeFocused();
});

test('subject search filters all English packs by subject and related terms without another catalog request', async ({page}) => {
  await stubCatalog(page, `
    if (['wiki_subject_catalog','wiki_catalog','wiki_catalog_editions'].includes(command)) {
      window.__catalogCalls = [...(window.__catalogCalls || []),command];
    }
  `);
  await openCatalog(page);
  const search = page.getByRole('searchbox', {name:'Find a Wikipedia pack'});
  await expect(search).toBeVisible();
  const names = ['Computer science','Chemistry','Physics','Mathematics'];
  for (const name of names) await expect(page.getByRole('button',{name:'Inspect ' + name,exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Inspect English Wikipedia',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:/^Download [0-9]/})).toHaveCount(0);
  const calls = () => page.evaluate(() => Reflect.get(window,'__catalogCalls'));
  const initial = await calls();
  expect(initial).toContain('wiki_subject_catalog');
  for (const [query, subject] of [['Computer science','Computer science'],['chemistry','Chemistry'],['physics','Physics'],['maths','Mathematics'],['computer architecture','Computer science'],['artificial intelligence','Computer science']]) {
    await search.fill(query);
    await expect(page.getByRole('button', {name:'Inspect ' + subject, exact:true})).toBeVisible();
    await expect(page.getByRole('button', {name:'Inspect English Wikipedia',exact:true})).toHaveCount(0);
  }
  await search.fill('');
  await expect(page.getByRole('button',{name:'Inspect Chemistry',exact:true})).toBeVisible();
  expect(await calls()).toEqual(initial);
});

test('a narrower search can save only selected articles to a named pack and read them offline', async ({page,context}) => {
  await stubCatalog(page, `
    if (command === 'wiki_save_articles') window.__savedArticles = args;
    if (command === 'wiki_download') { throw new Error('A custom pack must not download a complete subject'); }
  `);
  await openCatalog(page);
  await page.getByRole('searchbox',{name:'Find a Wikipedia pack'}).fill('computer architecture');
  await page.getByRole('button',{name:'Choose articles',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Choose Wikipedia articles'});
  const architecture = dialog.getByRole('checkbox',{name:'Computer architecture',exact:true});
  const cpu = dialog.getByRole('checkbox',{name:'Central processing unit',exact:true});
  const instruction = dialog.getByRole('checkbox',{name:'Instruction set architecture',exact:true});
  await expect(architecture).toBeVisible();
  await expect(cpu).toBeVisible();
  await architecture.check();
  await instruction.check();
  await expect(cpu).not.toBeChecked();
  await dialog.getByRole('textbox',{name:'Pack name',exact:true}).fill('My architecture course');
  await dialog.getByRole('button',{name:'Save 2 articles',exact:true}).click();
  await expect(page.getByRole('heading',{name:'My architecture course',exact:true})).toBeVisible();
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__savedArticles')?.ids?.length)).toBe(2);
  await context.setOffline(true);
  await expect(page.getByRole('button',{name:'Central processing unit',exact:true})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Instruction set architecture',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Computer architecture',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Computer architecture',exact:true})).toBeVisible();
  await expect(page.locator('[data-passage-text]').first()).toBeVisible();
});

test('a custom pack keeps selections across searches and a failed save', async ({page}) => {
  await stubCatalog(page, `
    if (command === 'wiki_save_articles' && !window.__saveRetried) {
      window.__saveRetried = true;
      throw new Error('Offline for this attempt');
    }
  `);
  await openCatalog(page);
  await page.getByRole('searchbox',{name:'Find a Wikipedia pack'}).fill('artificial intelligence');
  await page.getByRole('button',{name:'Choose articles',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Choose Wikipedia articles'});
  await expect(dialog.getByRole('button',{name:'Save articles',exact:true})).toBeDisabled();
  await dialog.getByRole('checkbox',{name:'Machine learning',exact:true}).check();
  const search = dialog.getByRole('searchbox',{name:'Search Wikipedia articles'});
  await search.fill('computer architecture');
  await search.press('Enter');
  await dialog.getByRole('checkbox',{name:'Instruction set architecture',exact:true}).check();
  await dialog.getByRole('textbox',{name:'Pack name'}).fill('Systems and learning');
  const save = dialog.getByRole('button',{name:'Save 2 articles',exact:true});
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('Offline for this attempt');
  await expect(dialog.getByRole('textbox',{name:'Pack name'})).toHaveValue('Systems and learning');
  await save.click();
  await expect(page.getByRole('heading',{name:'Systems and learning',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Machine learning',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Instruction set architecture',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Computer architecture',exact:true})).toHaveCount(0);
});

test('inspecting a subject exposes its contents, size and exact downloadable edition before any transfer', async ({page}) => {
  const textId = '81dc09b9-8c46-4e68-9c79-000000000002';
  const imagesId = '81dc09b9-8c46-4e68-9c79-000000000003';
  await stubCatalog(page, `
    if (command === 'wiki_subject_catalog') {
      const base = {collection:'wikipedia_en_chemistry',title:'Chemistry by Wikipedia',description:'A synthetic set of chemistry articles.',language:'eng',date:'2026-01-01',articleCount:1234};
      return [
        {...base,id:'${imagesId}',edition:'maxi',pictures:true,bytes:17*1024**2,previewUrl:'https://library.kiwix.org/viewer#chemistry-images'},
        {...base,id:'${textId}',edition:'nopic',pictures:false,bytes:7*1024**2,previewUrl:'https://library.kiwix.org/viewer#chemistry-text'},
      ];
    }
    if (command === 'wiki_download') { window.__downloaded = args.id; return; }
  `);
  await page.setViewportSize({width:390,height:760});
  await openCatalog(page);
  const inspect = page.getByRole('button',{name:'Inspect Chemistry',exact:true});
  await inspect.focus();
  await inspect.press('Enter');
  const detail = page.getByRole('region',{name:'Chemistry',exact:true});
  await expect(detail).toContainText('1,234 archive entries');
  await expect(detail).toContainText('A synthetic set of chemistry articles.');
  const textOnly = detail.getByRole('radio',{name:'Full articles · 7 MiB'});
  const images = detail.getByRole('radio',{name:'Full articles and images · 17 MiB'});
  await expect(textOnly).toBeChecked();
  await expect(textOnly).toHaveAccessibleDescription('No images');
  const preview = detail.getByRole('link',{name:'Preview articles online'});
  await expect(preview).toHaveAttribute('href','https://library.kiwix.org/viewer#chemistry-text');
  await expect(detail.getByRole('button', {name:'Download 7 MiB',exact:true})).toBeEnabled();
  await images.focus();
  await images.press('Space');
  await expect(images).toBeChecked();
  await expect(preview).toHaveAttribute('href','https://library.kiwix.org/viewer#chemistry-images');
  expect(await page.evaluate(() => Reflect.get(window,'__downloaded'))).toBeUndefined();
  const download = detail.getByRole('button',{name:'Download 17 MiB',exact:true});
  await download.focus();
  await download.press('Enter');
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__downloaded'))).toBe(imagesId);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('getting the first pack from the empty shelf opens subject search and keeps the full encyclopedia optional', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Library',exact:true}).click();
  await page.getByRole('button', {name:'Offline Wikipedia',exact:true}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs',exact:true}).click();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toBeFocused();
  await expect(page.getByRole('button',{name:'Inspect Computer science',exact:true})).toBeVisible();
  const inspect = page.getByRole('button',{name:'Inspect English Wikipedia',exact:true});
  await expect(inspect).toHaveAttribute('aria-expanded','false');
  await inspect.focus();
  await inspect.press('Enter');
  const english = page.getByRole('region',{name:'English Wikipedia',exact:true});
  await expect(english.getByRole('radio')).toHaveCount(3);
  await expect(english.getByRole('radio',{name:/^Full articles ·/})).toBeChecked();
  await expect(english.getByRole('button',{name:/^Download /})).toBeEnabled();
});

test('searching for English Wikipedia allows inspecting and reopening the selected edition offline', async ({page,context}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button', {name:'Open learning library'}).click();
  await page.getByRole('searchbox', {name:'Search library'}).fill('English Wikipedia');
  await page.getByRole('button', {name:'Find a Wikipedia pack'}).click();
  const search = page.getByRole('searchbox', {name:'Find a Wikipedia pack'});
  await expect(search).toHaveValue('English Wikipedia');
  await page.getByRole('button',{name:'Inspect English Wikipedia',exact:true}).click();
  const english = page.getByRole('region', {name:'English Wikipedia',exact:true});
  const intros = english.getByRole('radio',{name:/^Article introductions/});
  await intros.check();
  await english.getByRole('button',{name:/^Download /}).click();
  await english.getByRole('button',{name:'Browse',exact:true}).click();
  await context.setOffline(true);
  await expect(page.getByRole('heading',{name:/English Wikipedia/})).toBeVisible();
  await expect(page.getByRole('button',{name:'Moon',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(intros).toBeChecked();
  await expect(english.getByRole('button',{name:'Browse',exact:true})).toBeFocused();
  await expect(search).toHaveValue('English Wikipedia');
});

test('the catalog starts in English and keeps pagination and focus when browsing another language', async ({page}) => {
  await stubCatalog(page, `
    if (command === 'wiki_catalog_languages') { window.__languageReads = (window.__languageReads || 0) + 1; return ['eng','spa','deu']; }
    if (command === 'wiki_catalog') {
      const sample = {id:'${topicPackId}', collection:'example-astronomy', title:'Astronomy', description:'', language:'eng', date:'', articleCount:2, pictures:false, edition:'nopic', bytes:8400};
      if (args.query) return {entries:[],next:null,total:0};
      if (args.complete && !args.language) return {entries:[
        {...sample,collection:'wikipedia_en_all',title:'Wikipedia'},
        {...sample,id:'simple',collection:'wikipedia_en-simple_all',title:'Wikipedia in simple English'},
        {...sample,id:'ab',collection:'wikipedia_ab_all',title:'Авикипедиа',language:'abk'},
      ],next:null,total:3};
      if (!args.language) return {entries:[{...sample,title:'Any language edition'}],next:null,total:1};
      if (args.language === 'eng') return {entries:[{...sample,title:'English topic pack'}],next:null,total:1};
      if (args.language !== 'spa') return {entries:[],next:null,total:0};
      return args.start ? {entries:[{...sample,title:'Wikipedia',collection:'wikipedia_es_all',language:'spa'}],next:null,total:2}
        : {entries:[{...sample,title:'Música',language:'spa'}],next:1,total:2};
    }
  `);
  await openCatalog(page);
  await expect(page.getByRole('button', {name:'Inspect Computer science', exact:true})).toBeVisible();
  const languages = page.locator('.wiki-language summary');
  await expect(languages).toContainText('English');
  expect(await page.evaluate(() => Reflect.get(window,'__languageReads') || 0)).toBe(0);
  await languages.focus();
  await languages.press('Enter');
  await page.getByRole('button',{name:'All languages',exact:true}).click();
  await expect(languages).toBeFocused();
  await expect(page.getByText('Any language edition',{exact:true})).toBeVisible();
  const whole = page.getByRole('checkbox',{name:'Full Wikipedias only'});
  await whole.check();
  await expect(page.getByText('Wikipedia · English',{exact:true})).toBeVisible();
  await expect(page.getByText('Wikipedia in simple English',{exact:true})).toBeVisible();
  await expect(page.getByText('Авикипедиа',{exact:true})).toBeVisible();
  await whole.uncheck();
  await expect(page.getByText('Any language edition',{exact:true})).toBeVisible();
  await expect(languages).toContainText('All languages');
  const search = page.getByRole('searchbox',{name:'Find a Wikipedia pack'});
  await search.fill('Spanish');
  await search.press('Enter');
  await expect(page.getByText(/No packs match this search/)).toBeVisible();
  await languages.click();
  const languageSearch = page.getByRole('searchbox',{name:'Filter languages'});
  await expect(languageSearch).toBeFocused();
  await languageSearch.fill('spa');
  await expect(page.getByRole('button',{name:'Spanish spa'})).toBeVisible();
  await languageSearch.press('Enter');
  await expect(search).toHaveValue('');
  await expect(page.getByText('Música',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Next page'}).click();
  await expect(page.getByText('Wikipedia · Spanish',{exact:true})).toBeVisible();
  await expect(page.getByText('Complete language collection')).toBeVisible();
  await expect(page.getByRole('button',{name:'Next page'})).toBeDisabled();
  await page.getByRole('button',{name:'Download',exact:true}).click();
  await page.getByRole('button',{name:'Browse',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Astronomy · example pack'})).toBeVisible();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await expect(languages).toHaveText(/Spanish/);
  await expect(page.getByRole('button',{name:'Browse',exact:true})).toBeFocused();
  await expect(page.getByText('Wikipedia · Spanish',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Previous page'}).click();
  await expect(page.getByText('Música',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Downloaded (1)'}).click();
  await expect(page.getByRole('region',{name:'Downloaded packs'}).getByRole('button',{name:'Remove Astronomy · example pack'})).toBeVisible();
});

test('a failed subject catalog keeps the local shelf accessible and can be retried', async ({page}) => {
  await stubCatalog(page, `
    if (command === 'wiki_subject_catalog' && !window.__catalogAvailable) throw new Error('Subject catalog offline');
    if (command === 'wiki_packs') return [{id:'local',title:'Saved course',language:'eng',bytes:1234,articles:2,searchReady:true,indexedArticles:2}];
  `);
  await openCatalog(page);
  await expect(page.getByRole('alert')).toContainText('Subject catalog offline');
  await page.getByRole('button',{name:'Downloaded (1)'}).click();
  await expect(page.getByRole('region',{name:'Downloaded packs'}).getByText('Saved course',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Catalog',exact:true}).click();
  await expect(page.getByRole('alert')).toContainText('Subject catalog offline');
  await page.evaluate(() => Reflect.set(window,'__catalogAvailable',true));
  await page.getByRole('button',{name:'Retry',exact:true}).click();
  await expect(page.getByRole('button',{name:'Inspect Mathematics',exact:true})).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('inspecting a subject with a paused edition resumes that exact transfer', async ({page}) => {
  const pausedId = 'b1bdb6d7-0960-448a-8b77-6210b511aa32';
  await stubCatalog(page, `
    if (command === 'wiki_subject_catalog') {
      const base = {collection:'wikipedia_en_physics', title:'Physics by Wikipedia', language:'eng', date:'', description:'', articleCount:12};
      return [
        {...base,id:'aaa62c5f-fc17-47f6-9e35-095a758b9743',edition:'nopic',pictures:false,bytes:1024**2},
        {...base,id:'${pausedId}',edition:'maxi',pictures:true,bytes:3*1024**2},
      ];
    }
    if (command === 'wiki_progress') return [{
      id:'${pausedId}', title:'Physics', phase:window.__resumed ? 'downloading' : 'paused', completed:1, total:3,
    }];
    if (command === 'wiki_download') { window.__resumed = args.id; return; }
  `);
  await openCatalog(page);
  await page.getByRole('button',{name:'Inspect Physics',exact:true}).click();
  const detail = page.getByRole('region', {name:'Physics',exact:true});
  await expect(detail.getByRole('radio', {name:'Full articles and images · 3 MiB'})).toBeChecked();
  await detail.getByRole('button', {name:'Resume download',exact:true}).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__resumed'))).toBe(pausedId);
  await expect(detail.getByRole('button', {name:'In progress',exact:true})).toBeDisabled();
});

test('the published archive directory and local ZIM import are available directly from the catalog', async ({page}) => {
  await page.goto('/tests/ui/legacy.html');
  await page.evaluate(() => { window.open = (url) => { Reflect.set(window,'archiveUrl',String(url)); return null; }; });
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('button',{name:'Download Wikipedia packs',exact:true}).click();
  const archive = page.getByRole('link',{name:'Older editions of Wikipedia on Kiwix'});
  await expect(archive).toHaveAttribute('href','https://download.kiwix.org/zim/wikipedia/');
  await archive.click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'archiveUrl'))).toBe('https://download.kiwix.org/zim/wikipedia/');
  await page.getByRole('button',{name:'Import .zim…'}).click();
  await expect(page.getByRole('alert')).toContainText('choose a .zim file');
});
