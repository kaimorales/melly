import { MarkdownAnswer } from './MarkdownAnswer';
import { Icon } from './icons';

// Lessons may contain a small ordered diagram. Each step is plain text, so a
// generated diagram has the same local rendering and accessible order as a list.
export function TeachingText({ text }: { text: string }) {
  const parts: React.ReactNode[] = [];
  const fence = /^(`{3,}|~{3,})([^\n]*)\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm;
  let cursor = 0;
  function prose(value: string) {
    return (
      <MarkdownAnswer key={parts.length} text={value} status="complete" sources={[]} onSource={() => {}} />
    );
  }
  for (const match of text.matchAll(fence)) {
    if (match[2].trim() !== 'steps') continue;
    const lines = match[3]
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length < 2 || lines.length > 6 || lines.some((line) => line.length > 150)) continue;
    if (match.index > cursor) parts.push(prose(text.slice(cursor, match.index)));
    parts.push(
      <ol key={parts.length} aria-label="Sequence" className="teaching-steps">
        {lines.map((line, i) => (
          <li key={i}>
            <span>{line}</span>
            {i < lines.length - 1 && <Icon name="right" />}
          </li>
        ))}
      </ol>,
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(prose(text.slice(cursor)));
  return <>{parts}</>;
}
