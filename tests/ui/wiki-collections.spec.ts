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
      if (command === 'wiki_catalog') {
        const base = {collection:'sky',title:'Astronomy',description:'A selection of articles.',language:'eng',date:'2026-01-01',articleCount:15};
        const editions = [{...base,id:'text',edition:'nopic',bytes:1024*1024,pictures:false},{...base,id:'images',edition:'maxi',bytes:5*1024*1024,pictures:true}];
        return {entries:editions,next:null};
      }
      if (command === 'wiki_download') { window.__downloaded = args.id; return; }
    `;
    await route.fulfill({response,body:(await response.text()).replace('switch (command) {', wrapper + 'switch (command) {')});
  });
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('button', {name:'Manage packs'}).click();
  await page.getByRole('button', {name:'Find packs'}).click();
  await expect(page.getByText('15 articles', {exact:false})).toBeVisible();
  const editions = page.getByRole('combobox', {name:'Edition of Astronomy'});
  await expect(editions).toHaveValue('text');
  await expect(editions.locator('option:checked')).toContainText('1 MiB');
  await editions.selectOption('images');
  await expect(editions.locator('option:checked')).toContainText('5 MiB');
  await expect(page.getByText('No pictures', {exact:true})).toHaveCount(0);
  await page.getByRole('button', {name:'Download',exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as {__downloaded?:string}).__downloaded)).toBe('images');
});

test('getting the first pack opens the catalog directly from an empty offline shelf', async ({page}) => {
  await page.goto('/');
  await page.getByRole('button', {name:'Library', exact:true}).click();
  await page.getByRole('button', {name:/Offline Wikipedia.*Browse articles/}).click();
  await page.getByRole('button', {name:'Get a pack'}).click();
  await expect(page.getByRole('searchbox', {name:'Find a Wikipedia pack'})).toBeFocused();
  await expect(page.getByRole('button', {name:'Download', exact:true})).toBeVisible();
});
