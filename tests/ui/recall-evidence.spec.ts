import { expect, test } from '@playwright/test';

test('a scheduled transfer exercise survives leaving and keeps first and revised answers',async({page})=>{
  await page.goto('/tests/ui/legacy.html');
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

test('an open-ended review can request a fresh example beside its source',async({page})=>{
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
  await page.getByRole('button',{name:/field-notes.md/}).first().click();
  await page.getByRole('button',{name:/Select passage/}).first().click();
  await page.getByRole('button',{name:'Add note'}).click();
  await page.getByLabel('Your note').fill('Keep the eyepiece constant.');
  await page.getByLabel('Practice this later').check();
  await page.getByLabel('Question to revisit').fill('Why use the same eyepiece?');
  await page.getByRole('button',{name:'Save note',exact:true}).click();
  await page.getByRole('button',{name:'Practice now'}).click();
  await page.getByLabel('Your answer').fill('It makes the observations comparable.');
  await page.getByRole('button',{name:'Compare with source'}).click();
  await page.getByRole('button',{name:'Good',exact:true}).click();
  await page.getByRole('button',{name:'Try a new example in the reader'}).click();
  const tutor = page.getByRole('complementary',{name:'Passage tutor'});
  await expect(tutor).toContainText('A new practice question');
  await expect(tutor.getByRole('button',{name:'Generate question'})).toBeEnabled();
  await expect(page.getByRole('heading',{name:'field-notes.md'})).toBeVisible();
});

test('older evidence stays inspectable after a concept accumulates over thirty attempts',async({page})=>{
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
  const projectId=await page.getByLabel('Library project').inputValue();
  await page.evaluate(async projectId=>{
    const url=performance.getEntriesByType('resource').find(entry=>/\/src\/mock-backend\.ts(?:\?|$)/.test(entry.name))!.name;
    const {mockBackend}=await import(url);
    for(let i=0;i<32;i++)await mockBackend.invoke('knowledge_record',{projectId,input:{
      id:crypto.randomUUID(),concept:'Orbit',question:'Prediction '+i,criterion:'Use the given orbit.',firstAnswer:'An example answer.',usedHint:false,
      variant:'orbit-'+i,outcome:'ungraded',basis:'self',reason:'Compare the explanation.',
      source:{kind:'wiki',id:'sample/orbit',locator:'Law',quote:'Kepler describes the orbit.',title:'Orbit'},
    }});
  },projectId);
  await page.getByRole('button',{name:'Knowledge map',exact:true}).click();
  await page.getByRole('button',{name:/Orbit.*Encountered/}).click();
  await expect(page.locator('.concept-attempt')).toHaveCount(30);
  await page.getByRole('button',{name:'Earlier attempts'}).click();
  await expect(page.locator('.concept-attempt')).toHaveCount(32);
  await page.getByText('Prediction 0',{exact:true}).click();
  await expect(page.getByText('An example answer.',{exact:true}).last()).toBeVisible();
});
