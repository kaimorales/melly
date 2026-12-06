import type { CSSProperties } from 'react';

const icons = {
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  path: 'M4 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm12-10a2 2 0 1 0 4 0 2 2 0 1 0-4 0ZM8 17h4a3 3 0 0 0 0-6h-1a2 2 0 0 1 0-4h5',
  sidebar: 'M9 4v16 M6 8v.01 M6 11v.01 M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  edit: 'm16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10',
  settings: 'M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  search: 'm21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z',
  folder: 'M2.25 12.75V12A2.25 2.25 0 0 1 4.5 9.75h15A2.25 2.25 0 0 1 21.75 12v.75m-8.69-6.44-2.12-2.12a1.5 1.5 0 0 0-1.061-.44H4.5A2.25 2.25 0 0 0 2.25 6v12a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18V9a2.25 2.25 0 0 0-2.25-2.25h-5.379a1.5 1.5 0 0 1-1.06-.44Z',
  map: 'M6 7a2.5 2.5 0 1 1 0 .01Zm12-3a2.5 2.5 0 1 1 0 .01Zm-1 14a2.5 2.5 0 1 1 0 .01ZM8.5 6.4l7-1.8M7.7 8.8l7.6 7.4',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0Zm-3 6a6 6 0 0 0 12 0m-6 6v4m-3 0h6',
  book: 'M12 6.5C9.2 4.5 5.3 4.3 2.5 5.3v13.3c3.1-1.1 6.7-.8 9.5 1.1 2.8-1.9 6.4-2.2 9.5-1.1V5.3C18.7 4.3 14.8 4.5 12 6.5Zm0 0v13.2',
  file: 'M6 3h8l4 4v14H6V3Zm8 0v5h4M9 12h6m-6 4h6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2',
  globe: 'M12 21a9.004 9.004 0 0 0 8.716-6.747M12 21a9.004 9.004 0 0 1-8.716-6.747M12 21c2.485 0 4.5-4.03 4.5-9S14.485 3 12 3m0 18c-2.485 0-4.5-4.03-4.5-9S9.515 3 12 3m0 0a8.997 8.997 0 0 1 7.843 4.582M12 3a8.997 8.997 0 0 0-7.843 4.582m15.686 0A11.953 11.953 0 0 1 12 10.5c-2.998 0-5.74-1.1-7.843-2.918m15.686 0A8.959 8.959 0 0 1 21 12c0 .778-.099 1.533-.284 2.253m0 0A17.919 17.919 0 0 1 12 16.5c-3.162 0-6.133-.815-8.716-2.247m0 0A9.015 9.015 0 0 1 3 12c0-1.605.42-3.113 1.157-4.418',
  up: 'M4.5 10.5 12 3m0 0 7.5 7.5M12 3v18',
  right: 'M13.5 4.5 21 12m0 0-7.5 7.5M21 12H3',
  external: 'M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25',
  copy: 'M16.5 8.25V6a2.25 2.25 0 0 0-2.25-2.25H6A2.25 2.25 0 0 0 3.75 6v8.25A2.25 2.25 0 0 0 6 16.5h2.25m8.25-8.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-7.5A2.25 2.25 0 0 1 8.25 18v-1.5m8.25-8.25h-6a2.25 2.25 0 0 0-2.25 2.25v6',
  message: 'M2.25 12.76c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 0 1 1.037-.443 48.282 48.282 0 0 0 5.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z',
  down: 'm19.5 8.25-7.5 7.5-7.5-7.5',
  chevron: 'm8.25 4.5 7.5 7.5-7.5 7.5',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  check: 'm5 12 4 4L19 6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  lock: 'M7 10V7a5 5 0 0 1 10 0v3M6 10h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z',
  tune: 'M3 7h18M3 17h18M7 4v6M16 14v6',
  spark: 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8M5.6 18.4 18.4 5.6',
  home: 'M3 9.5 10 3.5l7 6M5 7.8v8.7a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7.8M8.5 17.5V12.5h3v5',
  printer: 'M6 7V3.5a.5.5 0 0 1 .5-.5h7a.5.5 0 0 1 .5.5V7M5 14H3.5A1.5 1.5 0 0 1 2 12.5v-4A1.5 1.5 0 0 1 3.5 7h13A1.5 1.5 0 0 1 18 8.5v4a1.5 1.5 0 0 1-1.5 1.5H15M6 12h8v5H6v-5ZM14.5 9.5h.01',
} as const;

export type IconName = keyof typeof icons;

const viewBoxes: Partial<Record<IconName, string>> = {
  home: '0 0 20 20',
  printer: '0 0 20 20',
};

export function Icon({
  name,
  className = '',
  style,
}: {
  name: IconName | (string & {});
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      className={`icon ${className}`}
      viewBox={viewBoxes[name as IconName] || '0 0 24 24'}
      aria-hidden="true"
      style={style}
    >
      <path d={icons[name as IconName] || icons.spark} />
    </svg>
  );
}

export function ProviderIcon({ id, theme, small = false }: { id: string; theme: string; small?: boolean }) {
  const file: Record<string, string> = {
    chatgpt: `chatgpt-${theme === 'light' ? 'black' : 'white'}.svg`, grok: `grok-${theme === 'light' ? 'black' : 'white'}.svg`,
    openrouter: theme === 'light' ? 'openrouter-grape.svg' : 'openrouter-cloud.svg', deepseek: 'deepseek.svg',
    claude: 'claude-spark.svg', 'muse-api': 'meta-symbol.svg', gemini: 'gemini-color.png',
    'qwen-standard': 'qwen.png', 'qwen-token-plan': 'qwen.png', moonshot: `kimi-${theme === 'light' ? 'light' : 'dark'}.svg`,
  };
  const className = small ? 'provider-logo' : 'provider-icon';
  if ((id === 'ollama' || id === 'ollama-local')) return <span className={`${className} provider-ollama`}><img src="/providers/ollama.svg" alt="" /></span>;
  if (file[id]) return <img className={className} src={`/providers/${file[id]}`} alt="" />;
  if (id === 'custom' || id.startsWith('compatible:') || id === 'mock') return <Icon name={id === 'mock' ? 'spark' : 'tune'} className={`${className} provider-icon-custom`} />;
  const initials: Record<string, string> = { claude: 'C', gemini: 'G', 'muse-api': 'M', deepseek: 'D', moonshot: 'K' };
  return <span aria-hidden="true" className={`${className} provider-letter`} style={small ? { fontSize: 15 } : undefined}>{id.startsWith('qwen') ? 'Q' : initials[id] || id[0].toUpperCase()}</span>;
}
