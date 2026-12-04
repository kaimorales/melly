import { useEffect, useId, useMemo, useState } from 'react';
import { backend } from './backend';
import { Icon } from './icons';
import { WikiArticlePicker } from './WikiArticlePicker';
import { WikiSubjectDetail } from './WikiSubjectDetail';
import { wikiSubjectMatches, wikiSubjectTitle } from './wiki-subjects';
import { wikiSize, type WikiCatalogEntry, type WikiPack, type WikiProgress } from './wiki-types';

interface Subject {
  id: string;
  title: string;
  editions: WikiCatalogEntry[];
  encyclopedia: boolean;
}
interface PackActions {
  packs: WikiPack[];
  active: WikiProgress[];
  onDownload(id: string): void;
  onBrowse(id: string, edition?: WikiCatalogEntry): void;
}
const commonSubjects = ['wikipedia_en_computer', 'wikipedia_en_chemistry', 'wikipedia_en_physics', 'wikipedia_en_mathematics'];
const subjectKey = (entry: WikiCatalogEntry) => JSON.stringify([entry.collection || entry.title, entry.language]);
let lastSubjects: WikiCatalogEntry[] | null = null;

function groupSubjects(entries: WikiCatalogEntry[]) {
  const bySubject = new Map<string, Subject>();
  for (const entry of entries) {
    const id = subjectKey(entry);
    const subject = bySubject.get(id);
    if (subject) subject.editions.push(entry);
    else bySubject.set(id, {id, title: wikiSubjectTitle(entry), editions: [entry],
      encyclopedia: entry.collection === 'wikipedia_en_all' || entry.collection === 'wikipedia_en-simple_all'});
  }
  for (const subject of bySubject.values()) subject.editions.sort((a, b) => (a.bytes || Infinity) - (b.bytes || Infinity));
  function rank(subject: Subject) {
    const position = commonSubjects.indexOf(subject.editions[0].collection);
    return position < 0 ? commonSubjects.length : position;
  }
  return [...bySubject.values()].sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
}

export function WikiSubjectCatalog({query, resume, onClear, ...actions}: PackActions & {
  query: string;
  resume?: WikiCatalogEntry;
  onClear(): void;
}) {
  const [entries, setEntries] = useState(lastSubjects);
  const [expanded, setExpanded] = useState<string | null>(() => resume ? subjectKey(resume) : null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const returning = !!resume;
  useEffect(() => {
    if (returning && lastSubjects && !retry) return;
    let live = true;
    setError('');
    backend.invoke<WikiCatalogEntry[]>('wiki_subject_catalog').then(result => {
      if (live) { lastSubjects = result; setEntries(result); }
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [retry, returning]);
  const subjects = useMemo(() => {
    const available = entries || [];
    return groupSubjects(resume && !available.some(entry => entry.id === resume.id) ? [...available, resume] : available);
  }, [entries, resume]);
  const matches = query ? subjects.filter(subject => subject.editions.some(edition => wikiSubjectMatches(edition, query))) : subjects;
  const sections = query ? [{heading: 'Matching packs', subjects: matches}] : [
    {heading: 'Subject packs', subjects: matches.filter(subject => !subject.encyclopedia)},
    {heading: 'Full encyclopedias', subjects: matches.filter(subject => subject.encyclopedia)},
  ];
  return <>
    {query && <CustomPackChoice topic={query} onBrowse={actions.onBrowse}/>}
    {error && <p className="wiki-error" role="alert">{error} <button className="button" onClick={() => setRetry(n => n + 1)}>Retry</button></p>}
    {!entries && !error && <p className="wiki-muted" role="status">Looking up subject packs…</p>}
    {entries && !matches.length && <div className="wiki-empty">
      <h3>{query ? 'No matching subject pack' : 'No English packs available'}</h3>
      {query && <button className="button" onClick={onClear}>Browse all subjects</button>}
    </div>}
    {sections.filter(section => section.subjects.length > 0).map(section =>
      <section className="wiki-subject-section" key={section.heading} aria-label={section.heading}>
        <div className="wiki-topic-head"><h3>{section.heading}</h3>
          <small aria-live="polite">{section.subjects.length} {section.subjects.length === 1 ? 'pack' : 'packs'}</small></div>
        <div className="wiki-subject-list">{section.subjects.map(subject => <SubjectRow key={subject.id} subject={subject}
          expanded={expanded === subject.id} onToggle={() => setExpanded(open => open === subject.id ? null : subject.id)}
          resume={resume && subjectKey(resume) === subject.id ? resume : undefined} showPicker={!query && !subject.encyclopedia} {...actions}/>)}</div>
      </section>)}
  </>;
}

function SubjectRow({subject, expanded, onToggle, resume, showPicker, ...actions}: PackActions & {
  subject: Subject;
  expanded: boolean;
  onToggle(): void;
  resume?: WikiCatalogEntry;
  showPicker: boolean;
}) {
  const detailId = useId();
  const descriptionId = useId();
  const {editions, title} = subject;
  const smallest = editions[0];
  const largest = editions[editions.length - 1];
  const size = (smallest.bytes && smallest.bytes < largest.bytes ? 'From ' : '') + wikiSize(smallest.bytes);
  const installed = editions.some(entry => actions.packs.some(pack => pack.id === entry.id));
  return <div className="wiki-subject-row wiki-collection">
    <button className="wiki-subject-toggle" aria-label={(expanded ? 'Close ' : 'Inspect ') + title} aria-describedby={descriptionId}
      aria-controls={expanded ? detailId : undefined} aria-expanded={expanded} onClick={onToggle}>
      <span className="wiki-subject-label"><strong>{title}</strong>
        <small id={descriptionId}>{[size, smallest.articleCount != null && smallest.articleCount.toLocaleString() + ' entries', installed && 'Downloaded'].filter(Boolean).join(' · ')}</small></span>
      <span className="wiki-inspect">{expanded ? 'Close' : 'Inspect'}<Icon name="chevron"/></span>
    </button>
    {expanded && <section className="wiki-subject-detail" id={detailId} aria-label={title}>
      <WikiSubjectDetail title={title} editions={editions} resume={resume} {...actions}/>
      {showPicker && <CustomPackChoice topic={title} onBrowse={actions.onBrowse}/>}
    </section>}
  </div>;
}

function CustomPackChoice({topic, onBrowse}: {topic: string; onBrowse(id: string): void}) {
  return <div className="wiki-custom-topic"><div>
    <strong>Make a smaller pack</strong><p>Pick individual Wikipedia articles about “{topic}”.</p>
  </div><WikiArticlePicker topic={topic} onBrowse={onBrowse}/></div>;
}
