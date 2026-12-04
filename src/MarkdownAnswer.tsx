import { createContext, memo, useContext, useMemo } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { CitedFigure, resolveFigure } from './CitedFigure';
import { MarkdownCodeBlock } from './CodeBlock';
import { MarkdownInlineCode } from './MathFormula';
import { normalizeMathDelimiters, remarkMathPresentation } from './math-markdown';
import { sourceIcon } from './source-icon';
import { Icon } from './icons';
import type { Source } from './types';
import { rehypeProseReveal, StreamingSpan, useProseReveal } from './stream-prose';

const FigureContext = createContext<{sources:Source[]; onSource(source:Source):void} | null>(null);

// Keep this renderer's identity stable while the Markdown around an image streams in.
function MarkdownFigure({src, alt}: {src?: string | Blob; alt?: string}) {
  const context = useContext(FigureContext);
  const figure = context && resolveFigure(typeof src === 'string' ? src : undefined, context.sources);
  return figure ? <CitedFigure {...figure} onSource={context.onSource} /> : <span className="message-status">[Image{alt ? ': ' + alt : ''}]</span>;
}

// Only the changing answer needs Markdown work on a streaming frame. Earlier
// answers retain their parsed tree and code/math workers remain lazy.
export const MarkdownAnswer = memo(function MarkdownAnswer({ text, sources, status, onSource }: { text: string; status: string; sources: Source[]; onSource: (source: Source) => void }) {
  const markdown = useMemo(() => normalizeMathDelimiters(text), [text]);
  const arrivals = useProseReveal(markdown, status);
  const revealPlugins = useMemo(() => [[rehypeProseReveal, { arrivals }] as [typeof rehypeProseReveal, { arrivals: typeof arrivals }]], [arrivals]);
  return <FigureContext.Provider value={{sources,onSource}}><div className="markdown"><ReactMarkdown rehypePlugins={revealPlugins} remarkPlugins={[remarkGfm, remarkMath, remarkMathPresentation]} urlTransform={url => (url.startsWith('melly-source:') || url.startsWith('melly-figure:')) ? url : defaultUrlTransform(url)} components={{
    a: ({ href, children }) => {
      if (href?.startsWith('melly-source:')) {
        const source = sources.find(entry => entry.id === href.slice('melly-source:'.length));
        return source ? <button className="source inline-source" aria-label={`Open source ${source.title}`} title={source.snippet} onClick={() => onSource(source)}><Icon name={sourceIcon(source)} /><span>{children}</span><Icon name={source.kind === 'web' ? 'external' : 'right'} /></button> : <span>{children}</span>;
      }
      return <a href={href} onClick={event => { event.preventDefault(); if (href) onSource({ id: '', kind: 'web', title: String(children), url: href, chatId: null, messageId: null, snippet: '' }); }}>{children}</a>;
    },
    img: MarkdownFigure,
    span: StreamingSpan,
    pre: MarkdownCodeBlock,
    code: MarkdownInlineCode,
  }}>{markdown}</ReactMarkdown></div></FigureContext.Provider>;
});
