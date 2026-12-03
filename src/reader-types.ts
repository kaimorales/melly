export type ReaderReference = {
  kind: 'file' | 'wiki';
  id: string;
  locator: string;
  title: string;
  quote: string;
};

export type ReaderTarget = Pick<ReaderReference, 'kind' | 'id'> & Partial<Pick<ReaderReference, 'locator' | 'title' | 'quote'>>;

/** Article paths can contain punctuation and Unicode. Preserve both halves without a delimiter convention. */
export function wikiTarget(packId: string, path: string, title: string, locator = ''): ReaderTarget {
  return { kind: 'wiki', id: JSON.stringify([packId, path]), title, locator };
}

export function wikiAddress(id: string): { packId: string; path: string } {
  let address: unknown;
  try { address = JSON.parse(id); } catch { /* Report the same error for all invalid addresses. */ }
  if (!Array.isArray(address) || address.length !== 2 || !address.every(value => typeof value === 'string' && value.length > 0)) {
    throw new Error('This offline article address is incomplete. Open the article from its pack again.');
  }
  return { packId: address[0], path: address[1] };
}
