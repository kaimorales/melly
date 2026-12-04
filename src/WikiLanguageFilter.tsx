import { useEffect, useMemo, useRef, useState } from 'react';
import { backend } from './backend';

const names = new Intl.DisplayNames(undefined, {type:'language'});
const languageName = (code: string) => /^[a-z]{2,3}$/.test(code) ? names.of(code) || code : code;
export function wikiLanguageLabel(language: string) {
  return language.split(',').map(code => languageName(code.trim())).join(' / ');
}

export function WikiLanguageFilter({value, onChange}: {value: string; onChange(code: string): void}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    function outside(event: PointerEvent) {
      if (menu.current && !menu.current.contains(event.target as Node)) menu.current.open = false;
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => {
    if (!open || codes) return;
    let live = true;
    setError('');
    backend.invoke<string[]>('wiki_catalog_languages').then(items => {
      if (live) setCodes(items);
    }).catch(reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [open, codes, retry]);

  const options = useMemo(() => (codes || []).map(code => ({code, label: languageName(code), short: Intl.getCanonicalLocales(code)[0]}))
    .sort((a,b) => a.label.localeCompare(b.label)), [codes]);
  const term = filter.trim().toLocaleLowerCase();
  const matches = options.filter(option => !term || option.label.toLocaleLowerCase().includes(term) || option.code.includes(term) || option.short === term);
  function close() {
    if (menu.current) menu.current.open = false;
    trigger.current?.focus({preventScroll:true});
  }
  function choose(code: string) {
    if (code !== value) onChange(code);
    close();
  }
  return <details className="wiki-language" ref={menu} onToggle={e => {
    setOpen(e.currentTarget.open);
    if (!e.currentTarget.open) setFilter('');
  }} onKeyDown={e => {
    if (open && e.key === 'Escape') { e.preventDefault(); close(); }
  }} onBlur={e => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) e.currentTarget.open = false;
  }}>
    <summary ref={trigger}>Language <strong>{value ? languageName(value) : 'All languages'}</strong></summary>
    {open && <div className="wiki-language-menu">
      <input ref={search} type="search" className="wiki-language-search" aria-label="Filter languages" placeholder="Find a language or code…" value={filter}
        onChange={e => setFilter(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && term && matches.length === 1) { e.preventDefault(); choose(matches[0].code); }
        }} />
      <div className="wiki-language-options" role="group" aria-label="Pack languages">
        {!term && <button aria-pressed={!value} onClick={() => choose('')}>All languages</button>}
        {matches.map(option => <button key={option.code} aria-pressed={option.code === value} onClick={() => choose(option.code)}>
          <span>{option.label}</span><small>{option.code}</small></button>)}
      </div>
      {error ? <p className="wiki-error" role="alert">{error} <button className="text-action" onClick={() => setRetry(n => n + 1)}>Retry languages</button></p>
        : !codes ? <p className="wiki-muted" role="status">Loading languages…</p>
        : !matches.length && term && <p className="wiki-muted">No matching languages.</p>}
    </div>}
  </details>;
}
