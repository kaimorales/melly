import type { Basis, Outcome } from './knowledge-api';
import type { StudySource } from './study-types';

export interface ReaderExercise {
  question: string;
  criterion: string;
  hint: string;
  variant: string;
  concept: string;
  expected?: number;
  solution?: string;
}

function numbers() {
  const pair = crypto.getRandomValues(new Uint16Array(2));
  return [2 + pair[0] % 8, 11 + pair[1] % 10];
}

function weightedSum(a: number, b: number): ReaderExercise {
  return {
    concept: 'Weighted sum', variant: 'weighted-sum:' + a + ':' + b,
    question: `Two attention weights are 0.25 and 0.75. Their scalar values are ${a} and ${b}, respectively. What is the weighted output? Enter one number.`,
    hint: 'Multiply each value by its own weight, then add the two contributions.',
    criterion: 'Multiply each value by its corresponding weight and add.',
    expected: (a + 3 * b) / 4,
    solution: `0.25 × ${a} + 0.75 × ${b} = ${(a + 3 * b) / 4}. The values can contribute differently even when their weights are close.`,
  };
}

function dotProduct(a: number, b: number): ReaderExercise {
  return {
    concept: 'Dot product', variant: 'dot-product:' + a + ':' + b,
    question: `A query vector is [1, 2] and a key vector is [${a}, ${b}]. What is their unscaled dot product? Enter one number.`,
    hint: 'Multiply matching coordinates, then add.',
    criterion: 'Sum the products of corresponding vector coordinates.',
    expected: a + 2 * b, solution: `1 × ${a} + 2 × ${b} = ${a + 2 * b}.`,
  };
}

export function recognizedConcept(source: StudySource): 'Dot product' | 'Weighted sum' | null {
  if (/\bdot[ -]product\b/i.test(source.quote)) return 'Dot product';
  if (/\bweighted (?:sum|average)\b/i.test(source.quote) ||
      (/\battention\b/i.test(source.title + ' ' + source.quote) && /\bweights?\b/i.test(source.quote) && /\bvalues?\b/i.test(source.quote))) return 'Weighted sum';
  return null;
}

export function exerciseFor(source: StudySource): ReaderExercise {
  const [a, b] = numbers();
  const conceptHint = recognizedConcept(source);
  if (conceptHint === 'Dot product') return dotProduct(a, b);
  if (conceptHint === 'Weighted sum') return weightedSum(a, b);
  const section = source.kind === 'wiki' ? source.locator.replace(/^#/, '').replaceAll('_', ' ') : '';
  const concept = section && !/^(?:lead|intro|introduction|overview)$/i.test(section) ? section : source.title;
  return {
    concept: [...concept].slice(0, 80).join(''), variant: 'explain-in-context',
    question: 'Explain the main idea of the selected passage in your own words. Give a new example or prediction that follows from it.',
    hint: 'What changes, what stays the same, and why?',
    criterion: 'Identify the main claim, explain why it holds, and use it in an example consistent with the passage.',
  };
}

/** Only questions from the built-in numeric families get an automatic transfer variant. */
export function savedExercise(question: string): ReaderExercise | null {
  const weights = /^Two attention weights are 0\.25 and 0\.75\. Their scalar values are (\d+) and (\d+), respectively\. What is the weighted output\? Enter one number\.$/.exec(question);
  const dot = /^A query vector is \[1, 2\] and a key vector is \[(\d+), (\d+)\]\. What is their unscaled dot product\? Enter one number\.$/.exec(question);
  const match = weights || dot;
  if (!match) return null;
  const a = Number(match[1]), b = Number(match[2]);
  if (a < 2 || a > 9 || b < 11 || b > 20) return null;
  return weights ? weightedSum(a, b) : dotProduct(a, b);
}

export function nextExercise(question: string): ReaderExercise | null {
  const original = savedExercise(question);
  if (!original) return null;
  const generate = original.concept === 'Weighted sum' ? weightedSum : dotProduct;
  const [a,b] = numbers();
  const next = generate(a,b);
  return next.variant === original.variant ? generate(a === 9 ? 2 : a + 1,b) : next;
}

export function assessExercise(exercise: ReaderExercise, answer: string): {outcome: Outcome; basis: Basis; reason: string} {
  if (exercise.expected === undefined) return {
    outcome: 'ungraded', basis: 'self', reason: 'Open explanation. Compare it with the criterion and the selected passage.',
  };
  const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(answer.trim());
  if (!numeric) return { outcome: 'ungraded', basis: 'worked', reason: 'The numerical check needs a single number. Your original response is saved as written.' };
  return { outcome: Number(answer.trim()) === exercise.expected ? 'correct' : 'incorrect', basis: 'worked', reason: exercise.solution! };
}
