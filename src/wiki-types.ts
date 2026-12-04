export interface WikiPack {
  id: string;
  title: string;
  language: string;
  bytes: number;
  articles: number;
  searchReady: boolean;
  indexedArticles: number;
}
export interface WikiHit { packId: string; path: string; title: string; snippet: string }
export interface WikiCatalogPage { entries: WikiCatalogEntry[]; next: number | null; total: number }
export interface WikiPackLocation {
  query?: string;
  language?: string;
  complete?: boolean;
  offsets?: number[];
  installed?: boolean;
  resumeId?: string;
  resumeEdition?: WikiCatalogEntry;
}
export interface WikiCatalogEntry {
  collection: string;
  previewUrl?: string | null;
  articleCount: number | null;
  pictures: boolean | null;
  id: string;
  title: string;
  description: string;
  language: string;
  date: string;
  edition: string;
  bytes: number;
}
export interface WikiProgress { title?: string; id: string; phase: string; completed: number; total: number }
export const wikiArchiveDirectory = 'https://download.kiwix.org/zim/wikipedia/';

const editionNames: Record<string, string> = {mini:'Article introductions', nopic:'Full articles', maxi:'Full articles and images'};
export const wikiEditionName = (edition: string) => editionNames[edition] || edition || 'Standard';

export function wikiSize(bytes: number) {
  if (!bytes) return 'Size unavailable';
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KiB`;
  if (bytes < 1024 ** 3) return `${Math.ceil(bytes / 1024 ** 2)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}
