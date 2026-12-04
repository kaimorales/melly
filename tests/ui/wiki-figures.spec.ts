import { expect, test } from '@playwright/test';

test('an answer renders a verified archived figure with credit and reopens its cited section', async ({page}) => {
  const remote: string[] = [];
  page.on('request', request => { if (request.url().includes('untrusted.invalid')) remote.push(request.url()); });
  await page.route('**/tests/ui/fixtures/historical-entry.tsx*', route => route.fulfill({
    contentType:'application/javascript', body:"import '/tests/ui/fixtures/cited-figure.tsx';",
  }));
  await page.route('**/src/backend.ts*', route => route.fulfill({contentType:'application/javascript', body:`
    export const nativeApp = false;
    window.archiveRequests = [];
    export const backend = {async invoke(command, args) {
      window.archiveRequests.push([command, args]);
      if (command === 'wiki_figure' && args.packId === 'night-sky' && args.path === 'Moon' && args.section === 'Motion' && args.number === 1)
        return {image:{path:'orbit.png',alt:'Orbital positions',caption:'Archived caption.',author:'Test observatory',license:'CC0'},originalUrl:'https://en.wikipedia.org/wiki/Moon'};
      if (command === 'wiki_image' && args.packId === 'night-sky' && args.path === 'orbit.png')
        return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2+EAAAAASUVORK5CYII=';
      throw new Error('No such image');
    }};
  `}));
  await page.goto('/tests/ui/legacy.html');
  const figure = page.getByRole('figure', {name:'Archived caption.'});
  await expect(figure.getByRole('img', {name:'Orbital positions'})).toBeVisible();
  await expect(figure).toContainText('Test observatory · CC0');
  await expect(figure.getByRole('button', {name:'Original article ↗'})).toBeVisible();
  await figure.getByRole('button', {name:'Open source passage'}).click();
  await expect(page.getByLabel('Opened passage')).toHaveText('Moon · Motion');
  expect(await page.getByRole('img').count()).toBe(1);
  expect(remote).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as {archiveRequests: unknown[]}).archiveRequests.length)).toBe(2);
});
