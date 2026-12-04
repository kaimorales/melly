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
    solution: `0.25 × ${a} + 0.75 × ${b} = ${(a + 3 * b) / 4}. Each contribution depends on both its weight and the value it scales.`,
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

function attentionWeight(a:number, b:number): ReaderExercise {
  return {
    concept:'Attention weights', variant:'relative-weights:'+a+':'+b,
    question:`Two unnormalized attention scores after exponentiation are ${a} and ${b}. By what factor is the second normalized weight larger than the first? Round to two decimal places.`,
    hint:'Both positive scores are divided by the same sum.',
    criterion:'Divide the second positive score by the first. Normalization preserves their ratio.',
    expected:Number((b/a).toFixed(2)),solution:`Both weights share denominator ${a+b}. Their ratio is ${b} ÷ ${a}, or ${(b/a).toFixed(2)} to two decimal places.`,
  };
}

function valueVector(a:number,b:number): ReaderExercise {
  return {
    concept:'Value vectors', variant:'value-coordinate:'+a+':'+b,
    question:`A value vector is [${a}, ${b}]. Its attention weight is 0.5. How much does it contribute to the second coordinate? Enter one number.`,
    hint:'Scale the second coordinate by the same attention weight.',
    criterion:'Select the second value coordinate and multiply it by the weight.',
    expected:b/2, solution:`Its contribution is 0.5 × ${b} = ${b/2}. The first coordinate contributes to a different output coordinate.`,
  };
}

function selfAttention(a:number,b:number): ReaderExercise {
  return {
    concept:'Self-attention', variant:'one-head:'+a+':'+b,
    question:`One self-attention head assigns equal weights to two tokens. Their one-dimensional values are ${a} and ${b}. If only the second value increases by 4 and the weights stay fixed, what is the new output? Enter one number.`,
    hint:'First update the second value. Equal normalized weights across two tokens are 0.5 each.',
    criterion:'Update the value while holding weights fixed, then mix both values with equal weights.',
    expected:(a+b+4)/2, solution:`The updated second value is ${b+4}. The output is (${a} + ${b+4}) / 2 = ${(a+b+4)/2}.`,
  };
}

const exercises = [
  {concept:'Dot product',make:dotProduct,match:/^A query vector is \[1, 2\] and a key vector is \[(\d+), (\d+)\]/},
  {concept:'Weighted sum',make:weightedSum,match:/^Two attention weights are 0\.25 and 0\.75\. Their scalar values are (\d+) and (\d+),/},
  {concept:'Attention weights',make:attentionWeight,match:/^Two unnormalized attention scores after exponentiation are (\d+) and (\d+)\./},
  {concept:'Value vectors',make:valueVector,match:/^A value vector is \[(\d+), (\d+)\]\./},
  {concept:'Self-attention',make:selfAttention,match:/^One self-attention head assigns equal weights to two tokens\. Their one-dimensional values are (\d+) and (\d+)\./},
];

export function recognizedConcept(source:StudySource): string | null {
  const text = source.quote;
  if (/\bdot[ -]product\b/i.test(text)) return 'Dot product';
  if (/\bweighted (?:sum|average)\b/i.test(text)) return 'Weighted sum';
  if (/\bvalue vectors?\b/i.test(text)) return 'Value vectors';
  if (/\battention weights?\b/i.test(text) || (/\battention\b/i.test(source.title) && /\bsoftmax\b/i.test(text))) return 'Attention weights';
  if (/\bself[ -]attention\b/i.test(text)) return 'Self-attention';
  return null;
}

export function exerciseFor(source: StudySource): ReaderExercise {
  const conceptHint = recognizedConcept(source);
  const family = exercises.find(item => item.concept === conceptHint);
  const [a,b] = numbers();
  if (family) return family.make(a,b);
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
  for (const family of exercises) {
    const match = family.match.exec(question);
    if (!match) continue;
    const a = Number(match[1]), b = Number(match[2]);
    if (a < 2 || a > 9 || b < 11 || b > 20) return null;
    const exercise = family.make(a,b);
    return exercise.question === question ? exercise : null;
  }
  return null;
}

export function nextExercise(question: string): ReaderExercise | null {
  const original = savedExercise(question);
  const family = exercises.find(item => item.concept === original?.concept);
  if (!original || !family) return null;
  const [a,b] = numbers();
  const next = family.make(a,b);
  return next.variant === original.variant ? family.make(a === 9 ? 2 : a + 1,b) : next;
}

export function assessExercise(exercise: ReaderExercise, answer: string): {outcome: Outcome; basis: Basis; reason: string} {
  if (exercise.expected === undefined) return {
    outcome: 'ungraded', basis: 'self', reason: 'Open explanation. Compare it with the criterion and the selected passage.',
  };
  const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(answer.trim());
  if (!numeric) return { outcome: 'ungraded', basis: 'worked', reason: 'The numerical check needs a single number. Your original response is saved as written.' };
  return { outcome: Number(answer.trim()) === exercise.expected ? 'correct' : 'incorrect', basis: 'worked', reason: exercise.solution! };
}
