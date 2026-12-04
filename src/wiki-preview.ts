// Data for the explicitly labeled browser preview. Native execution always goes to Rust.
import type { WikiCatalogEntry, WikiHit, WikiPack, WikiProgress } from './wiki-types';

const id = 'fbd2eee1-73e5-49e1-ad88-7529a2339194';
const entry: WikiCatalogEntry = {
  collection: 'example-astronomy', articleCount: 2, pictures: false,
  id, title: 'Astronomy · example pack', description: 'Two articles in the browser preview.',
  language: 'eng', date: '', edition: 'nopic', bytes: 8400,
};
const pack: WikiPack = { id, title: entry.title, language: entry.language, articles: 2, indexedArticles: 2, searchReady: true, bytes: entry.bytes };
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
let installed = false;
let transfer: WikiProgress | undefined;

export async function previewWiki(command: string, args: Record<string, unknown> = {}, emit?: (event: string, value: unknown) => void): Promise<unknown> {
  switch (command) {
    case 'wiki_catalog_languages': return ['eng'];
    case 'wiki_catalog_editions': return args.collection === entry.collection && args.language === entry.language ? [entry] : [];
    case 'wiki_catalog': {
      const entries = [entry].filter(e => !args.complete && (!args.language || e.language === args.language) && (!args.query || (e.title + ' Wikipedia').toLowerCase().includes(String(args.query).toLowerCase())));
      return {entries, next:null, total:entries.length};
    }
    case 'wiki_packs': return installed ? [pack] : [];
    case 'wiki_progress': return transfer ? [{ ...transfer }] : [];
    case 'wiki_import': throw new Error('Use the native Mac app to choose a .zim file.');
    case 'wiki_download': {
      if (args.id !== id) throw new Error('Unknown preview pack.');
      if (transfer && transfer.phase !== 'paused') throw new Error('Another preview transfer is running.');
      const job: WikiProgress = { id, title: entry.title, phase: 'downloading', completed: transfer?.completed || 0, total: 100 };
      transfer = job;
      try {
        for (const progress of [job.completed, 35, 70, 100].filter(p => p >= job.completed)) {
          if (transfer !== job) throw new Error('Pack operation cancelled');
          job.completed = progress; emit?.('wiki-progress', { ...job });
          await new Promise(resolve => window.setTimeout(resolve, 120));
        }
        if (transfer !== job) throw new Error('Pack operation cancelled');
        installed = true;
        return pack;
      } finally {
        if (transfer === job) transfer = undefined;
        emit?.('wiki-progress', { id, phase: 'finished', completed: 0, total: 0 });
      }
    }
    case 'wiki_cancel': if (transfer && args.id === transfer.id) transfer = { ...transfer, phase: 'paused' }; return;
    case 'wiki_discard_download': if (transfer?.phase === 'paused' && args.id === transfer.id) transfer = undefined; return;
    case 'wiki_index': if (installed && args.packId === id) return pack; throw new Error('Unknown preview pack.');
    case 'wiki_remove': if (args.packId === id) installed = false; return;
    case 'wiki_browse': {
      if (!installed || args.packId !== id) throw new Error('This preview pack is unavailable.');
      return {items: pages.map(p => ({packId:id,path:p.path,title:p.title,snippet:''})).sort((a,b) => a.title.localeCompare(b.title)), next:null};
    }
    case 'wiki_search': {
      if (!installed || (args.packId && args.packId !== id)) return [];
      const terms = String(args.query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      return pages.filter(page => !terms.length || terms.some(t => JSON.stringify(page).toLowerCase().includes(t)))
        .slice(0, Number(args.limit) || 20).map((p): WikiHit => ({ packId: id, path: p.path, title: p.title, snippet: p.sections[0].paragraphs[0] }));
    }
    case 'wiki_article': {
      const page = pages.find(p => p.path === args.path);
      if (!installed || args.packId !== id || !page) throw new Error('This preview article is unavailable.');
      return { ...page, packId: id, truncated: false };
    }
    case 'wiki_image': throw new Error('This text-only pack has no images.');
    default: throw new Error('Unknown wiki command.');
  }
}
