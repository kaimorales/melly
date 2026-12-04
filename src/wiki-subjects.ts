import type { WikiCatalogEntry } from './wiki-types';

// Kiwix supplies every collection and edition. These words guide a subject search to a
// related collection; only a catalog UUID can be downloaded.
const subjectTerms: Record<string, string> = {
  all: 'whole full complete encyclopedia encyclopaedia all of wikipedia in english',
  computer: 'computing computer science cs programming software hardware computer architecture cpu processors artificial intelligence ai machine learning algorithms',
  mathematics: 'math maths algebra geometry calculus statistics probability number theory',
  chemistry: 'chemical elements periodic table molecules organic chemistry',
  physics: 'mechanics quantum physics thermodynamics relativity optics electromagnetism',
  astronomy: 'space astrophysics cosmology planets stars',
  molcell: 'molecular biology cell biology genetics cellular',
  medicine: 'medical health anatomy',
  'climate-change': 'climate change global warming',
  geography: 'geography maps cartography',
  movies: 'film cinema filmmaking',
  'indian-cinema': 'film Indian cinema Bollywood',
  nollywood: 'film Nigerian cinema',
  football: 'soccer association football',
};

export function wikiSubjectTitle(entry: WikiCatalogEntry): string {
  switch (entry.collection) {
    case 'wikipedia_en_computer': return 'Computer science';
    case 'wikipedia_en_all': return 'English Wikipedia';
    case 'wikipedia_en-simple_all': return 'Simple English Wikipedia';
    default: return entry.title.replace(/ by Wikipedia$/i, '');
  }
}

function words(text: string): string[] {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

export function wikiSubjectMatches(entry: WikiCatalogEntry, query: string): boolean {
  const terms = words(query).filter(term => term !== 'pack' && term !== 'packs');
  const key = entry.collection.replace(/^wikipedia_en_/, '');
  const index = words([wikiSubjectTitle(entry), entry.title, entry.description, subjectTerms[key]].join(' '));
  return terms.every(term => index.some(word => word.startsWith(term)));
}
