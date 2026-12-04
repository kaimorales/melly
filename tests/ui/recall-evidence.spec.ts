import { expect, test } from '@playwright/test';

test('a scheduled transfer exercise survives leaving and keeps first and revised answers',async({page})=>{
  await page.goto('/');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
  const projectId=await page.getByLabel('Library project').inputValue();
  const original='Two attention weights are 0.25 and 0.75. Their scalar values are 3 and 14, respectively. What is the weighted output? Enter one number.';
  await page.evaluate(async({projectId,original})=>{
    const url=performance.getEntriesByType('resource').find(entry=>/\/src\/mock-backend\.ts(?:\?|$)/.test(entry.name))!.name;
    const {mockBackend}=await import(url);
    await mockBackend.invoke('study_save_note',{projectId,input:{id:crypto.randomUUID(),expectedVersion:null,question:original,
      body:'Weight each value.',source:{kind:'wiki',id:'sample/attention',locator:'Weights',title:'Attention',quote:'Multiply each value by its weight.'}}});
  },{projectId,original});
  await page.getByRole('button',{name:'Notes and connections'}).click();
  await page.getByRole('button',{name:/Weight each value/}).click();
  await page.getByRole('button',{name:'Practice now'}).click();
  const prompt=await page.locator('.study-prompt').innerText();
  expect(prompt).not.toBe(original);
  await page.getByLabel('Your answer').fill('99');
  await page.getByRole('button',{name:'Compare with source'}).click();
  await expect(page.getByText('How did recall feel?')).toBeVisible();
  await page.getByRole('button',{name:'Finish later'}).click();
  await page.getByRole('button',{name:/Weight each value/}).click();
  await page.getByRole('button',{name:'Practice now'}).click();
  await expect(page.locator('.study-prompt')).toHaveText(prompt);
  await expect(page.getByLabel('Your answer')).toHaveValue('99');
  await page.getByRole('button',{name:'Revise answer'}).click();
  await page.getByLabel('Your answer').fill('I used the wrong weights.');
  await page.getByRole('button',{name:'Compare with source'}).click();
  await page.getByRole('button',{name:'Hard',exact:true}).click();
  await page.getByRole('button',{name:'Back to notes'}).click();
  await page.getByRole('button',{name:/Weight each value/}).click();
  await page.getByText('Practice history (1)').click();
  await expect(page.getByText('99',{exact:true})).toBeVisible();
  await expect(page.getByText('I used the wrong weights.')).toBeVisible();
});
