import { expect, test, type Page } from '@playwright/test';

async function openCatalog(page: Page) {
  await page.goto('/');
  await page.getByRole('button', {name:'Open learning library'}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs', exact:true}).click();
}

const englishFamily = 'wikipedia_en_all';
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

test('a library miss can find a collection, download an edition and browse its titles offline', async ({page, context}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  const librarySearch = page.getByRole('searchbox', {name:'Search library'});
  await librarySearch.fill('Astronomy');
  await page.getByRole('button', {name:'Find a Wikipedia pack'}).click();
  const catalogSearch = page.getByRole('searchbox', {name:'Find a Wikipedia pack'});
  await expect(catalogSearch).toHaveValue('Astronomy');
  await expect(catalogSearch).toBeFocused();
  await expect(page.locator('.wiki-language summary')).toContainText('English');
  await expect(page.locator('.wiki-collection').filter({hasText:'Astronomy · example pack'})).toBeVisible();
  await expect(page.getByRole('region', {name:'English Wikipedia', exact:true})).toHaveCount(0);
  await catalogSearch.fill('unavailable subject');
  await page.getByRole('button', {name:'Search', exact:true}).click();
  await page.getByRole('button', {name:'Browse all collections'}).click();
  await expect(catalogSearch).toHaveValue('');
  const astronomy = page.locator('.wiki-collection').filter({hasText:'Astronomy · example pack'});
  await expect(astronomy.getByText('No pictures', {exact:true})).toBeVisible();
  await astronomy.getByRole('button', {name:'Download', exact:true}).click();
  await astronomy.getByRole('button', {name:'Browse', exact:true}).click();
  await context.setOffline(true);
  await expect(page.getByRole('heading', {name:'Astronomy · example pack'})).toBeVisible();
  const search = page.getByRole('searchbox', {name:'Search offline articles'});
  await expect(page.getByRole('button', {name:'Moon', exact:true})).toBeVisible();
  await search.fill('Tidal');
  await page.getByRole('button', {name:/^Tidal locking/}).click();
  await expect(page.getByRole('heading', {name:'Tidal locking', exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Back', exact:true}).click();
  await expect(search).toHaveValue('Tidal');
});

test('collection editions show distinct image availability, size and download identity', async ({page}) => {
  await stubCatalog(page, `
    if (command === 'wiki_catalog' || (command === 'wiki_catalog_editions' && args.collection === 'sky')) {
      const base = {collection:'sky',title:'Astronomy',description:'A selection of articles.',language:'eng',date:'2026-01-01',articleCount:15};
      const editions = [{...base,id:'text',edition:'nopic',bytes:1024*1024,pictures:false},{...base,id:'images',edition:'maxi',bytes:5*1024*1024,pictures:true}];
      if (command === 'wiki_catalog_editions') { window.__editionReads = true; return editions; }
      return {entries:editions.slice(0,1),next:1,total:editions.length};
    }
    if (command === 'wiki_download') { window.__downloaded = args.id; return; }
  `);
  await openCatalog(page);
  await expect(page.getByText('15 articles', {exact:false})).toBeVisible();
  const astronomy = page.locator('.wiki-collection').filter({hasText:'Astronomy'});
  const editions = astronomy.locator('summary[aria-label="Editions of Astronomy"]');
  await expect(editions).toContainText('1 MiB');
  expect(await page.evaluate(() => Reflect.get(window,'__editionReads'))).toBeUndefined();
  await editions.click();
  await astronomy.getByRole('radio',{name:'Full articles and images · 5 MiB'}).check();
  await expect(editions).toContainText('5 MiB');
  await expect(astronomy.getByText('No pictures', {exact:true})).toHaveCount(0);
  await astronomy.getByRole('button', {name:'Download',exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as {__downloaded?:string}).__downloaded)).toBe('images');
});

test('English Wikipedia shows three directly selectable sizes and sends the chosen edition UUID', async ({page}) => {
  const ids = {
    mini:'81dc09b9-8c46-4e68-9c79-000000000001',
    nopic:'81dc09b9-8c46-4e68-9c79-000000000002',
    maxi:'81dc09b9-8c46-4e68-9c79-000000000003',
  };
  await stubCatalog(page, `
    if (command === 'wiki_catalog_editions' && args.collection === '${englishFamily}' && args.language === 'eng') {
      const base = {collection:'${englishFamily}',title:'Wikipedia',description:'',language:'eng',date:'2026-01-01',articleCount:1234};
      return [
        {...base,id:'${ids.maxi}',edition:'maxi',pictures:true,bytes:17*1024**3},
        {...base,id:'${ids.mini}',edition:'mini',pictures:false,bytes:3*1024**3},
        {...base,id:'${ids.nopic}',edition:'nopic',pictures:false,bytes:7*1024**3},
      ];
    }
    if (command === 'wiki_download') { window.__downloaded = args.id; return; }
  `);
  await page.setViewportSize({width:390,height:760});
  await openCatalog(page);
  const english = page.getByRole('region', {name:'English Wikipedia', exact:true});
  const intros = english.getByRole('radio', {name:'Article introductions · 3.0 GiB'});
  const textOnly = english.getByRole('radio', {name:'Full articles · 7.0 GiB'});
  const images = english.getByRole('radio', {name:'Full articles and images · 17.0 GiB'});
  await expect(textOnly).toBeChecked();
  await expect(textOnly).toHaveAccessibleDescription('No images');
  await expect(english.getByRole('button', {name:'Download 7.0 GiB', exact:true})).toBeEnabled();
  await intros.check();
  await expect(english.getByRole('button', {name:'Download 3.0 GiB', exact:true})).toBeEnabled();
  await images.focus();
  await images.press('Space');
  await expect(images).toBeChecked();
  expect(await page.evaluate(() => Reflect.get(window,'__downloaded'))).toBeUndefined();
  const download = english.getByRole('button', {name:'Download 17.0 GiB', exact:true});
  await download.focus();
  await download.press('Enter');
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__downloaded'))).toBe(ids.maxi);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('getting the first pack opens the catalog directly from an empty offline shelf', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('button', {name:'Offline Wikipedia',exact:true}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs',exact:true}).click();
  const english = page.getByRole('region', {name:'English Wikipedia', exact:true});
  await expect(english.getByRole('heading', {name:'English Wikipedia', exact:true})).toBeVisible();
  await expect(english.getByRole('button', {name:/^Download .+iB$/})).toBeEnabled();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).not.toBeFocused();
  const currentEdition = english.getByRole('radio', {checked:true});
  for (let i = 0; i < 9 && !await currentEdition.evaluate(element => element === document.activeElement); i++) {
    await page.keyboard.press('Tab');
  }
  await expect(currentEdition).toBeFocused();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toBeVisible();
});

test('searching for English Wikipedia opens the edition picker and returns to the installed edition offline', async ({page,context}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Open learning library'}).click();
  const search = page.getByRole('searchbox', {name:'Search library'});
  await search.fill('English Wikipedia');
  await page.getByRole('button', {name:'Find a Wikipedia pack'}).click();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toHaveValue('English Wikipedia');
  const english = page.getByRole('region', {name:'English Wikipedia', exact:true});
  const intros = english.getByRole('radio', {name:/^Article introductions/});
  await intros.check();
  await english.getByRole('button', {name:/^Download /}).click();
  await english.getByRole('button', {name:'Browse',exact:true}).click();
  await context.setOffline(true);
  await expect(page.getByRole('heading',{name:/English Wikipedia/})).toBeVisible();
  await expect(page.getByRole('button', {name:'Moon',exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Back',exact:true}).click();
  await expect(intros).toBeChecked();
  await expect(english.getByRole('button', {name:'Browse',exact:true})).toBeFocused();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toHaveValue('English Wikipedia');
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
  await expect(page.getByText('English topic pack', {exact:true})).toBeVisible();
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

test('a failed English edition lookup leaves topic downloads and the local shelf usable, then recovers on retry', async ({page}) => {
  await stubCatalog(page, `
    if (command === 'wiki_catalog' && !args.query) args = {...args, query:'Astronomy'};
    if (command === 'wiki_catalog_editions' && args.collection === '${englishFamily}' && !window.__familyAvailable) {
      throw new Error('English edition service unavailable');
    }
  `);
  await openCatalog(page);
  const english = page.getByRole('region', {name:'English Wikipedia', exact:true});
  await expect(english.getByRole('alert')).toContainText('English edition service unavailable');
  await expect(english.getByRole('button', {name:/^Download/})).toHaveCount(0);
  const astronomy = page.locator('.wiki-collection').filter({hasText:'Astronomy · example pack'});
  await astronomy.getByRole('button', {name:'Download', exact:true}).click();
  await page.getByRole('button', {name:'Downloaded (1)'}).click();
  await page.getByRole('region', {name:'Downloaded packs'}).getByRole('button', {name:'Browse', exact:true}).click();
  await expect(page.getByRole('button', {name:'Moon',exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Back',exact:true}).click();
  await page.getByRole('button', {name:'Catalog',exact:true}).click();
  const retry = english.getByRole('button', {name:'Retry English editions'});
  await expect(retry).toBeVisible();
  await page.evaluate(() => Reflect.set(window,'__familyAvailable',true));
  await retry.click();
  await expect(english.getByRole('radio')).toHaveCount(3);
  await expect(english.getByRole('button', {name:/^Download /})).toBeEnabled();
  await expect(english.getByRole('alert')).toHaveCount(0);
  await expect(astronomy.getByRole('button', {name:'Browse', exact:true})).toBeEnabled();
});

test('a paused illustrated English edition is preselected and resumes its own transfer', async ({page}) => {
  const pausedId = 'b1bdb6d7-0960-448a-8b77-6210b511aa32';
  await stubCatalog(page, `
    if (command === 'wiki_catalog_editions' && args.collection === '${englishFamily}') {
      const base = {collection:'${englishFamily}', title:'Wikipedia', language:'eng', date:'', description:'', articleCount:12};
      return [
        {...base,id:'aaa62c5f-fc17-47f6-9e35-095a758b9743',edition:'nopic',pictures:false,bytes:1024**3},
        {...base,id:'${pausedId}',edition:'maxi',pictures:true,bytes:3*1024**3},
      ];
    }
    if (command === 'wiki_progress') return [{
      id:'${pausedId}', title:'Wikipedia', phase:window.__resumed ? 'downloading' : 'paused', completed:1, total:3,
    }];
    if (command === 'wiki_download') { window.__resumed = args.id; return; }
  `);
  await openCatalog(page);
  const english = page.getByRole('region', {name:'English Wikipedia', exact:true});
  await expect(english.getByRole('radio', {name:'Full articles and images · 3.0 GiB'})).toBeChecked();
  await english.getByRole('button', {name:'Resume download',exact:true}).click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__resumed'))).toBe(pausedId);
  await expect(english.getByRole('button', {name:'In progress',exact:true})).toBeDisabled();
});

test('the published archive directory and local ZIM import are available directly from the catalog', async ({page}) => {
  await page.goto('/');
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
