import type { ReaderHit, ReaderWiki } from './reader-types';

/** Literal words may be separated by line breaks in an offline source. */
export function findWords(term: string): RegExp | undefined {
  const words = term.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return;
  const escape = (word: string) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(words.map(escape).join('\\s+'), 'giu');
}

export function articleHits(article: ReaderWiki, term: string): ReaderHit[] {
  const pattern = findWords(term);
  if (!pattern) return [];
  const hits: ReaderHit[] = [];
  for (const section of article.sections) {
    for (const [paragraph, text] of section.paragraphs.entries()) {
      for (const match of text.matchAll(pattern)) {
        const start = match.index;
        // Keep the full phrase, plus enough context to distinguish repeated words.
        let left = Math.max(0, start - 45);
        let right = Math.min(text.length, start + match[0].length + 85);
        if (/[\uDC00-\uDFFF]/u.test(text.charAt(left))) left--;
        if (/[\uD800-\uDBFF]/u.test(text.charAt(right - 1))) right++;
        const quote = text.slice(left, right).trim();
        hits.push({page: 1, locator: section.id, label: section.heading || 'Introduction',
          quote, snippet: quote, paragraph, matchStart: start});
        if (hits.length === 50) return hits;
      }
    }
  }
  return hits;
}
