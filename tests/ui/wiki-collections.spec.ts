import { expect, test } from '@playwright/test';

test('a library miss can find a collection, download an edition and browse its titles offline', async ({page, context}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  const librarySearch = page.getByRole('searchbox', {name:'Search library'});
  await librarySearch.fill('Astronomy');
  await page.getByRole('button', {name:'Find a Wikipedia pack'}).click();
  const catalogSearch = page.getByRole('searchbox', {name:'Find a Wikipedia pack'});
  await expect(catalogSearch).toHaveValue('Astronomy');
  await catalogSearch.fill('unavailable subject');
  await page.getByRole('button', {name:'Search', exact:true}).click();
  await page.getByRole('button', {name:'Browse all collections'}).click();
  await expect(catalogSearch).toHaveValue('');
  await expect(page.getByText('No pictures', {exact:true})).toBeVisible();
  await page.getByRole('button', {name:'Download', exact:true}).click();
  await page.getByRole('button', {name:'Browse', exact:true}).click();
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
  await page.route('**/src/wiki-preview.ts*', async route => {
    const response = await route.fetch();
    const wrapper = `
      if (command === 'wiki_catalog' || command === 'wiki_catalog_editions') {
        const base = {collection:'sky',title:'Astronomy',description:'A selection of articles.',language:'eng',date:'2026-01-01',articleCount:15};
        const editions = [{...base,id:'text',edition:'nopic',bytes:1024*1024,pictures:false},{...base,id:'images',edition:'maxi',bytes:5*1024*1024,pictures:true}];
        if (command === 'wiki_catalog_editions') { window.__editionReads = true; return editions; }
        return {entries:editions.slice(0,1),next:1,total:editions.length};
      }
      if (command === 'wiki_download') { window.__downloaded = args.id; return; }
    `;
    await route.fulfill({response,body:(await response.text()).replace('switch (command) {', wrapper + 'switch (command) {')});
  });
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs',exact:true}).click();
  await expect(page.getByText('15 articles', {exact:false})).toBeVisible();
  const editions = page.locator('.wiki-edition summary');
  await expect(editions).toContainText('1 MiB');
  expect(await page.evaluate(() => Reflect.get(window,'__editionReads'))).toBeUndefined();
  await editions.click();
  await page.getByRole('radio',{name:'Full articles and images · 5 MiB'}).check();
  await expect(editions).toContainText('5 MiB');
  await expect(page.getByText('No pictures', {exact:true})).toHaveCount(0);
  await page.getByRole('button', {name:'Download',exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as {__downloaded?:string}).__downloaded)).toBe('images');
});

test('getting the first pack opens the catalog directly from an empty offline shelf', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('button', {name:'Offline Wikipedia',exact:true}).click();
  await page.getByRole('button', {name:'Download Wikipedia packs',exact:true}).click();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toBeFocused();
  await expect(page.getByRole('button', {name:'Download', exact:true})).toBeVisible();
});

test('all languages, language filtering and every results page work without loading the full catalog on entry', async ({page}) => {
  await page.route('**/src/wiki-preview.ts*', async route => {
    const response = await route.fetch();
    const wrapper = `
      if (command === 'wiki_catalog_languages') { window.__languageReads = (window.__languageReads || 0) + 1; return ['eng','spa','deu']; }
      if (command === 'wiki_catalog') {
        if (args.query) return {entries:[],next:null,total:0};
        if (args.complete) return {entries:[
          {...entry,collection:'wikipedia_en_all',title:'Wikipedia'},
          {...entry,id:'simple',collection:'wikipedia_en-simple_all',title:'Wikipedia in simple English'},
          {...entry,id:'ab',collection:'wikipedia_ab_all',title:'Авикипедиа',language:'abk'},
        ],next:null,total:3};
        if (!args.language) return {entries:[{...entry,title:'Any language edition'}],next:null,total:1};
        if (args.language !== 'spa') return {entries:[],next:null,total:0};
        return args.start ? {entries:[{...entry, title:'Wikipedia', collection:'wikipedia_es_all', language:'spa'}], next:null,total:2}
          : {entries:[{...entry, title:'Música',language:'spa'}],next:1,total:2};
      }
    `;
    await route.fulfill({response,body:(await response.text()).replace('switch (command) {', wrapper + 'switch (command) {')});
  });
  await page.goto('/');
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('button',{name:'Download Wikipedia packs',exact:true}).click();
  await expect(page.getByText('Any language edition',{exact:true})).toBeVisible();
  const whole = page.getByRole('checkbox',{name:'Full Wikipedias only'});
  await whole.check();
  await expect(page.getByText('Wikipedia · English',{exact:true})).toBeVisible();
  await expect(page.getByText('Wikipedia in simple English',{exact:true})).toBeVisible();
  await expect(page.getByText('Авикипедиа',{exact:true})).toBeVisible();
  await whole.uncheck();
  await expect(page.getByText('Any language edition',{exact:true})).toBeVisible();
  const languages = page.locator('.wiki-language summary');
  await expect(languages).toHaveText(/All languages/);
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'__languageReads') || 0)).toBe(0);
  const search = page.getByRole('searchbox',{name:'Find a Wikipedia pack'});
  await search.fill('Spanish');
  await search.press('Enter');
  await expect(page.getByText(/No packs match this search/)).toBeVisible();
  await languages.click();
  const languageSearch = page.getByRole('searchbox',{name:'Filter languages'});
  await expect(languageSearch).toBeFocused();
  await languageSearch.fill('spa');
  await page.getByRole('button',{name:'Spanish spa'}).click();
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

test('the published archive directory and local ZIM import are available directly from the catalog', async ({page}) => {
  await page.goto('/');
  await page.evaluate(() => { window.open = (url) => { Reflect.set(window,'archiveUrl',String(url)); return null; }; });
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.getByRole('button',{name:'Download Wikipedia packs',exact:true}).click();
  const archive = page.getByRole('link',{name:'Older Wikipedia editions'});
  await expect(archive).toHaveAttribute('href','https://download.kiwix.org/zim/wikipedia/');
  await archive.click();
  await expect.poll(() => page.evaluate(() => Reflect.get(window,'archiveUrl'))).toBe('https://download.kiwix.org/zim/wikipedia/');
  await page.getByRole('button',{name:'Import .zim…'}).click();
  await expect(page.getByRole('alert')).toContainText('choose a .zim file');
});
