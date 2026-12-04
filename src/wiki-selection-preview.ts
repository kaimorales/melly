// Synthetic articles for the browser preview. Native selections come from English Wikipedia.
const articles = [
  {id:1, title:'Computer architecture', words:20, text:'Computer architecture describes how the processor, memory and input/output devices work together.'},
  {id:2, title:'Central processing unit', words:18, text:'A central processing unit executes instructions for a computer.'},
  {id:3, title:'Instruction set architecture', words:16, text:'An instruction set defines the operations that software can request from a processor.'},
  {id:4, title:'Artificial intelligence', words:17, text:'Artificial intelligence studies ways for machines to perform tasks that require learning or reasoning.'},
  {id:5, title:'Machine learning', words:15, text:'Machine learning uses examples to fit a predictive model.'},
];

const pageFor = (article: typeof articles[number]) => ({
  path:article.title.replaceAll(' ','_'), title:article.title,
  sections:[{id:'lead', heading:'', paragraphs:[article.text], links:[],images:[]}],
});

export const customPreviewPages = new Map<string, ReturnType<typeof pageFor>[]>();

export function findPreviewArticles(query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return [];
  if (term === 'computing' || term === 'computer science' || term === 'computer architecture') return articles.slice(0,3);
  if (term === 'ai' || term === 'artificial intelligence') return articles.slice(3);
  return articles.filter(article => (article.title + ' ' + article.text).toLowerCase().includes(term));
}

export function savePreviewArticles(id: string, name: string, ids: number[]) {
  const selected = ids.map(pageId => articles.find(article => article.id === pageId));
  if (!name.trim() || !ids.length || ids.length > 32 || selected.some(article => !article)) throw new Error('Choose a name and articles for this pack.');
  const pages = selected.map(article => pageFor(article!));
  customPreviewPages.set(id,pages);
  return {id, title:name.trim(), language:'eng', bytes:JSON.stringify(pages).length, articles:pages.length, indexedArticles:pages.length, searchReady:true};
}
