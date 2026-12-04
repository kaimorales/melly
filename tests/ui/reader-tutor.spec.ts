import { expect, test, type Page } from '@playwright/test';

async function openNotes(page: Page) {
  await page.goto('/tests/ui/legacy.html');
  await page.getByRole('button',{name:'Try an example'}).click();
  await page.getByRole('button',{name:'Project options for Astronomy'}).click();
  await page.getByRole('menuitem',{name:'Open library'}).click();
  await page.getByRole('button',{name:/field-notes.md/}).first().click();
  await page.getByRole('button',{name:/Select passage/}).first().click();
}

test('practice covers the source, restores a draft and retains the original attempt after revision', async ({page}) => {
  await openNotes(page);
  await page.getByRole('button',{name:'Try it myself'}).click();
  const practice = page.getByLabel('Passage practice');
  await expect(page.locator('.reader-viewport')).toBeHidden();
  await practice.getByLabel('Concept',{exact:true}).fill('Controlled observations');
  await practice.getByLabel('Your answer').fill('An initial explanation.');
  await page.getByRole('button',{name:'Close tutor'}).click();
  await page.getByRole('button',{name:'Try it myself'}).click();
  await expect(practice.getByLabel('Your answer')).toHaveValue('An initial explanation.');
  await practice.getByRole('button',{name:'Show a hint and the passage'}).click();
  await expect(page.locator('.reader-viewport')).toBeVisible();
  await practice.getByRole('button',{name:'Check my answer'}).click();
  await expect(practice).toContainText('used a hint');
  await practice.getByText('Revise your explanation',{exact:true}).click();
  await practice.getByLabel('Revised explanation').fill('A clearer account after looking.');
  await practice.getByRole('button',{name:'Keep revision'}).click();
  await expect(practice.getByRole('button',{name:'Revision saved'})).toBeDisabled();
  await practice.getByRole('button',{name:'Save for review'}).click();
  await expect(practice.getByRole('button',{name:'Saved for review'})).toBeDisabled();
  await practice.getByRole('button',{name:'See learning evidence'}).click();
  await page.locator('.concept-attempt summary').first().click();
  await expect(page.getByText('An initial explanation.',{exact:true})).toBeVisible();
  await expect(page.locator('.concept-attempt').getByText('A clearer account after looking.',{exact:true})).toBeVisible();
});

test('a source-grounded model question, criterion and optional prerequisite enter practice only by choice',async ({page}) => {
  await openNotes(page);
  await page.getByRole('button',{name:'Ask',exact:true}).click();
  await page.getByLabel('Your question').fill('Keep this unfinished question.');
  await page.getByRole('button',{name:'Close tutor'}).click();
  await expect(page.getByRole('button',{name:'Ask',exact:true})).toBeFocused();
  // Synthetic provider replies from a deterministic fixture; the normal chat still resolves its citation and project.
  await page.evaluate(async () => {
    const {mockBackend} = await import('/src/mock-backend.ts');
    const invoke = mockBackend.invoke.bind(mockBackend);
    mockBackend.invoke = async (command,args) => {
      const result = await invoke(command,args);
      if (command !== 'messages') return result;
      return result.map((message,index) => {
        const prompt = result[index - 1]?.content || '';
        if (message.role !== 'assistant' || message.status !== 'complete') return message;
        if (prompt.startsWith('Create one unfamiliar application question')) return {...message,content:JSON.stringify({
          question:'Predict how swapping eyepieces could complicate a comparison of two sketches.',
          criterion:'Relate consistent equipment to comparable observations.',
          hint:'Consider the apparent field of view.',concept:'Comparable observations',
        })};
        if (prompt.startsWith('Assess my first answer')) return {...message,content:JSON.stringify({
          outcome:'partial',reason:'The selected passage identifies a fixed eyepiece. Explain how that controls scale.',
          prerequisite:{name:'Field of view',reason:'The same eyepiece helps keep the comparison consistent.'},
        })};
        return message;
      });
    };
  });
  await page.getByRole('button',{name:'Try it myself'}).click();
  await page.getByRole('button',{name:'Ask for a new example'}).click();
  const tutor = page.getByRole('complementary',{name:'Passage tutor'});
  await expect(tutor).toContainText('A new practice question');
  await tutor.getByRole('button',{name:'Generate question'}).click();
  await expect(tutor.getByLabel('Your question')).toHaveValue('Keep this unfinished question.');
  await tutor.getByRole('button',{name:'Try this question'}).click();
  const practice = page.getByLabel('Passage practice');
  await expect(practice).toContainText('swapping eyepieces');
  await practice.getByLabel('Your answer').fill('It would change the view.');
  await practice.getByRole('button',{name:'Check my answer'}).click();
  await practice.getByRole('button',{name:'Discuss with tutor'}).click();
  await tutor.getByText('Question and answer to share').click();
  await expect(tutor).toContainText('It would change the view.');
  await tutor.getByRole('button',{name:'Get tutor feedback'}).click();
  await tutor.getByRole('button',{name:'Keep tutor feedback'}).click();
  await expect(tutor.getByRole('button',{name:'Feedback kept'})).toBeDisabled();
  await tutor.getByRole('button',{name:'Suggest on map'}).click();
  await expect(tutor.getByRole('button',{name:'Added to map suggestions'})).toBeDisabled();
});

test('a built-in numerical transfer checks new examples with the model disconnected',async ({page}) => {
  await openNotes(page);
  const outcome = await page.evaluate(async () => {
    const {exerciseFor, nextExercise, savedExercise, assessExercise} = await import('/src/reader-exercise.ts');
    return ['A weighted sum of values.','Take the dot product of two vectors.','The attention weights sum to one.',
      'Each value vector represents token information.','Self-attention combines information across tokens.'].map(quote => {
      const original = exerciseFor({kind:'wiki',id:'test',locator:'attention',title:'Attention',quote});
      const next = nextExercise(original.question);
      return {concept:original.concept,same:savedExercise(original.question)?.variant === original.variant,different:next?.variant !== original.variant,
        correct:assessExercise(next,String(next.expected)),wrong:assessExercise(next,'-10'), prose:assessExercise(next,'I guessed '+next.expected)};
    });
  });
  expect(outcome.map(row => row.concept)).toEqual(['Weighted sum','Dot product','Attention weights','Value vectors','Self-attention']);
  for (const result of outcome) expect(result).toMatchObject({same:true,different:true,correct:{outcome:'correct',basis:'worked'},wrong:{outcome:'incorrect'},prose:{outcome:'ungraded'}});
});

test('narrow reader keeps the passage accessible and shares learning history only on an explicit send',async ({page}) => {
  await openNotes(page);
  await page.evaluate(async () => {
    const {mockBackend} = await import('/src/mock-backend.ts');
    const original = mockBackend.invoke.bind(mockBackend);
    window.readerSends = [];
    mockBackend.invoke = async (command,args) => {
      if (command === 'start_chat') window.readerSends.push(args);
      return original(command,args);
    };
  });
  await page.getByRole('button',{name:'Ask',exact:true}).click();
  await page.setViewportSize({width:390,height:810});
  const tutor = page.getByRole('complementary',{name:'Passage tutor'});
  const field = tutor.getByLabel('Your question');
  await expect(page.getByRole('button',{name:'Show sidebar'})).toBeVisible();
  await expect(field).toBeFocused();
  await expect(tutor.getByRole('checkbox',{name:'Include my learning history'})).not.toBeChecked();
  await field.fill('Explain these observations.');
  expect(await page.evaluate(() => window.readerSends)).toEqual([]);
  await tutor.getByRole('button',{name:'Send question'}).click();
  await tutor.getByRole('button',{name:'Save explanation'}).waitFor();
  await tutor.getByRole('checkbox',{name:'Include my learning history'}).check();
  await field.fill('Which related idea have I practiced?');
  await tutor.getByRole('button',{name:'Send question'}).click();
  await expect.poll(() => page.evaluate(() => window.readerSends.length)).toBe(2);
  const sends = await page.evaluate(() => window.readerSends);
  expect(sends[0]).toMatchObject({input:{providerId:'mock',folderContext:false,webSearch:false},learning:{progress:false,passage:{id:'demo-field-notes'}}});
  expect(sends[1].learning.progress).toBe(true);
  await tutor.getByRole('button',{name:'Close tutor'}).focus(); await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'Ask',exact:true})).toBeFocused();
  await expect(page.getByLabel('Selected passage actions')).toContainText('same eyepiece');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});
