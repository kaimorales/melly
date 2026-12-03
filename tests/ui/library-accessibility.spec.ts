import { expect, test, type Page } from '@playwright/test';

async function mainLibrary(page: Page) {
  const button = page.getByRole('button', {name:'Library', exact:true});
  if (!await button.isVisible()) await page.getByRole('button', {name:'Show sidebar'}).click();
  await button.focus();
  await button.press('Enter');
}

test('keyboard source selection preserves an unsent question and restores focus', async ({page}) => {
  await page.goto('/');
  const composer = page.getByRole('textbox', {name:'Message'});
  await composer.fill('Draft only. Which passage explains rotation?');
  const trigger = page.getByRole('button', {name:'Learning sources', exact:true});
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', {name:'Learning sources'});
  const wiki = dialog.getByRole('checkbox', {name:'Offline Wikipedia', exact:true});
  await expect(wiki).toBeFocused();
  await expect(dialog.getByRole('checkbox', {name:'Project files',exact:true})).toBeDisabled();
  await wiki.press('Space');
  await expect(wiki).toBeChecked();
  const done = dialog.getByRole('button', {name:'Done'});
  await done.focus(); await done.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-pressed','true');
  await expect(composer).toHaveValue('Draft only. Which passage explains rotation?');
  await expect(page.getByRole('button', {name:'Send message'})).toBeEnabled();
  await expect(page.getByLabel('Conversation')).toHaveCount(0);
});

test('narrow offline library can search an installed pack and attach a note to the chosen project', async ({page,context,baseURL}) => {
  const unexpected: string[] = [];
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(baseURL!).origin) return route.continue();
    unexpected.push(route.request().url()); return route.abort();
  });
  await page.setViewportSize({width:390,height:760});
  await page.goto('/');
  await page.getByRole('button',{name:'Try an example'}).click();
  await mainLibrary(page);
  await page.getByRole('combobox',{name:'Library project'}).selectOption('');
  await page.getByRole('button',{name:'Manage packs'}).click();
  await page.getByRole('button',{name:'Find packs'}).click();
  await page.getByRole('button',{name:'Download', exact:true}).click();
  await expect(page.getByRole('button',{name:'Browse',exact:true})).toBeVisible();
  await context.setOffline(true);
  await page.getByRole('button',{name:'Back',exact:true}).click();
  const search = page.getByRole('searchbox',{name:'Search library'});
  await expect(search).toBeFocused();
  await search.fill('Tidal');
  const result = page.getByRole('button',{name:/Tidal locking/}).first();
  await result.focus(); await result.press('Enter');
  await expect(page.getByRole('region',{name:'Tidal locking',exact:true}).first()).toBeFocused();
  const select = page.getByRole('button',{name:/Select passage in/}).first();
  await select.focus(); await select.press('Enter');
  await page.getByRole('button',{name:'Add note'}).click();
  await page.getByLabel('Library project').selectOption({label:'Writing'});
  await page.getByLabel('Your note').fill('Copied this idea into my own words.');
  await page.getByRole('button',{name:'Save note',exact:true}).click();
  await expect(page.getByText('Copied this idea into my own words.',{exact:true}).first()).toBeVisible();
  await page.getByRole('button',{name:'Go back'}).click();
  await expect(page.getByRole('heading',{name:'Tidal locking',exact:true})).toBeVisible();
  await page.getByRole('button',{name:/Select passage in/}).first().click();
  await page.getByRole('button',{name:'Connections',exact:true}).click();
  await expect(page.getByRole('button',{name:/Copied this idea/})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  expect(unexpected).toEqual([]);
});
