// Data for the explicitly labeled browser preview. Native execution always goes to Rust.
import type { WikiCatalogEntry, WikiHit, WikiPack, WikiProgress } from './wiki-types';
import { customPreviewPages, findPreviewArticles, savePreviewArticles } from './wiki-selection-preview';

const id = 'fbd2eee1-73e5-49e1-ad88-7529a2339194';
const entry: WikiCatalogEntry = {
  collection: 'example-astronomy', articleCount: 2, pictures: false,
  id, title: 'Astronomy · example pack', description: 'Two articles in the browser preview.',
  language: 'eng', date: '', edition: 'nopic', bytes: 8400,
};
const englishEditions = [
  {edition:'mini', bytes:15 * 1024 ** 3, pictures:false},
  {edition:'nopic', bytes:Math.round(49.1 * 1024 ** 3), pictures:false},
  {edition:'maxi', bytes:Math.round(111.4 * 1024 ** 3), pictures:true},
].map((format): WikiCatalogEntry => ({
  ...entry, ...format, id:'preview-en-' + format.edition, title:'English Wikipedia', collection:'wikipedia_en_all',
}));
const subjects = [
  {key:'computer', title:'Computer', article:'Computer architecture', paragraph:'A computer architecture defines how a processor, memory and input/output devices work together.'},
  {key:'chemistry', title:'Chemistry', article:'Chemical element', paragraph:'Atoms of a chemical element share the same number of protons.'},
  {key:'mathematics', title:'Mathematics', article:'Prime number', paragraph:'A prime number is a positive integer greater than one with exactly two positive divisors.'},
  {key:'physics', title:'Physics', article:'Momentum', paragraph:'For an object in classical mechanics, linear momentum is its mass times its velocity.'},
];
const subjectEditions = subjects.map((subject): WikiCatalogEntry => ({
  ...entry, id:'preview-subject-' + subject.key + '-nopic', collection:'wikipedia_en_' + subject.key,
  title:subject.title + ' by Wikipedia', description:'Includes “' + subject.article + '” in the browser preview.',
  articleCount:1,
}));
const catalog = [entry, ...englishEditions, ...subjectEditions];
const pages = [
  { path: 'Tidal_locking', title: 'Tidal locking', sections: [{
    id: 'Synchronous_rotation', heading: 'Synchronous rotation', paragraphs: [
      'Tidal locking can bring one body’s rotation into step with its orbit around another.',
      'The Moon rotates once per orbit, keeping approximately the same hemisphere turned toward Earth.',
    ], links: [{ label: 'Moon', path: 'Moon', fragment: 'Orbit' }], images: [],
  }] },
  { path: 'Moon', title: 'Moon', sections: [{
    id: 'Orbit', heading: 'Orbit and rotation', paragraphs: [
      'The Moon is Earth’s natural satellite. Its orbit takes about 27.3 days relative to the stars.',
      'Libration changes the viewing angle slightly, letting observers see beyond the average visible edge.',
    ], links: [{ label: 'Tidal locking', path: 'Tidal_locking', fragment: 'Synchronous_rotation' }], images: [],
  }] },
];
const installed = new Map<string, WikiPack>();
const transfers = new Map<string, WikiProgress>();

function previewPages(packId: string) {
  const customPages = customPreviewPages.get(packId);
  if (customPages) return customPages;
  const subject = subjects.find(item => 'preview-subject-' + item.key + '-nopic' === packId);
  if (!subject) return pages;
  return [{path:subject.article.replaceAll(' ', '_'), title:subject.article, sections:[{
    id:'Overview', heading:'Overview', paragraphs:[subject.paragraph], links:[], images:[],
  }]}];
}

export async function previewWiki(command: string, args: Record<string, unknown> = {}, emit?: (event: string, value: unknown) => void): Promise<unknown> {
  switch (command) {
    case 'wiki_subject_catalog': return catalog;
    case 'wiki_pack_examples': {
      const packId = String(args.id);
      if (!catalog.some(item => item.id === packId)) throw new Error('Unknown preview edition.');
      return previewPages(packId).slice(0,6).map(page => page.title);
    }
    case 'wiki_find_articles': return findPreviewArticles(String(args.query || ''));
    case 'wiki_save_articles': {
      const pack = savePreviewArticles(String(args.jobId), String(args.name), args.ids as number[]);
      installed.set(pack.id, pack);
      return pack;
    }
    case 'wiki_catalog_languages': return ['eng'];
    case 'wiki_catalog_editions': return catalog.filter(item => item.collection === args.collection && item.language === args.language);
    case 'wiki_catalog': {
      const query = String(args.query || '').trim().toLowerCase();
      const entries = catalog.filter(item => (!args.complete || item.collection === 'wikipedia_en_all')
        && (!args.language || item.language === args.language) && (item.title + ' Wikipedia').toLowerCase().includes(query));
      return {entries, next:null, total:entries.length};
    }
    case 'wiki_packs': return [...installed.values()];
    case 'wiki_progress': return [...transfers.values()].map(job => ({...job}));
    case 'wiki_import': throw new Error('Use the native Mac app to choose a .zim file.');
    case 'wiki_download': {
      const item = catalog.find(option => option.id === args.id);
      if (!item) throw new Error('Unknown preview pack.');
      const transfer = transfers.get(item.id);
      if (transfer && transfer.phase !== 'paused') throw new Error('This preview transfer is running.');
      const job: WikiProgress = { id:item.id, title:item.title, phase:'downloading', completed:transfer?.completed || 0, total:100 };
      transfers.set(item.id, job);
      try {
        for (const progress of [job.completed, 35, 70, 100].filter(p => p >= job.completed)) {
          if (transfers.get(item.id) !== job) throw new Error('Pack operation cancelled');
          job.completed = progress; emit?.('wiki-progress', { ...job });
          await new Promise(resolve => window.setTimeout(resolve, 120));
        }
        if (transfers.get(item.id) !== job) throw new Error('Pack operation cancelled');
        const count = previewPages(item.id).length;
        const pack: WikiPack = {id:item.id, title:item.title, language:item.language, articles:count, indexedArticles:count, searchReady:true, bytes:item.bytes};
        installed.set(item.id, pack);
        return pack;
      } finally {
        if (transfers.get(item.id) === job) {
          transfers.delete(item.id);
          emit?.('wiki-progress', { id:item.id, phase:'finished', completed:0, total:0 });
        }
      }
    }
    case 'wiki_cancel': {
      const job = transfers.get(String(args.id));
      if (job) transfers.set(job.id, {...job, phase:'paused'});
      return;
    }
    case 'wiki_discard_download': if (transfers.get(String(args.id))?.phase === 'paused') transfers.delete(String(args.id)); return;
    case 'wiki_index': {
      const pack = installed.get(String(args.packId));
      if (pack) return pack;
      throw new Error('Unknown preview pack.');
    }
    case 'wiki_remove': {
      const packId = String(args.packId);
      customPreviewPages.delete(packId);
      installed.delete(packId);
      return;
    }
    case 'wiki_browse': {
      const packId = String(args.packId);
      if (!installed.has(packId)) throw new Error('This preview pack is unavailable.');
      return {items: previewPages(packId).map(p => ({packId,path:p.path,title:p.title,snippet:''})).sort((a,b) => a.title.localeCompare(b.title)), next:null};
    }
    case 'wiki_search': {
      const terms = String(args.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      return [...installed.keys()].filter(packId => !args.packId || args.packId === packId)
        .flatMap(packId => previewPages(packId)
          .filter(page => !terms.length || terms.some(t => JSON.stringify(page).toLowerCase().includes(t)))
          .map((p): WikiHit => ({packId, path:p.path, title:p.title, snippet:p.sections[0]?.paragraphs[0] || ''})))
        .slice(0, Number(args.limit) || 20);
    }
    case 'wiki_article': {
      const page = previewPages(String(args.packId)).find(p => p.path === args.path);
      if (!installed.has(String(args.packId)) || !page) throw new Error('This preview article is unavailable.');
      return { ...page, packId: args.packId, truncated: false };
    }
    case 'wiki_image': throw new Error('This text-only pack has no images.');
    default: throw new Error('Unknown wiki command.');
  }
}
