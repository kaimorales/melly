import { useEffect, useRef, useState } from 'react';
import { backend } from './backend';
import { Dialog } from './dialogs';
import { Icon } from './icons';
import { FilePageBody } from './SourceReaderPage';
import { ReaderPagination } from './SourceReaderNavigation';
import { CourseReaderDiscussion } from './CourseReaderDiscussion';
import { CoursePageNotes } from './CoursePageNotes';
import { materialsApi, type MaterialStudyTarget } from './course-materials-api';
import { selectedPassage, type FileReaderPage, type ReaderBlock, type ReaderPosition } from './reader-types';
import type { StudySource } from './study-types';
import './reader.css';

interface Props {
  projectId: string;
  fileId: string;
  title: string;
  initialPage?: number;
  source?: StudySource;
  mode: 'citation' | 'reader' | 'companion';
  close: () => void;
  discuss?: boolean;
  studyBusy?: boolean;
  readingStatus?: string;
  indexingDetails?: string;
  study?: (target: MaterialStudyTarget) => void;
  onPageChange?: (page: number) => void;
}

export function CourseDocument({
  projectId,
  fileId,
  title,
  initialPage,
  source,
  mode,
  close,
  study,
  discuss,
  studyBusy,
  readingStatus,
  indexingDetails,
  onPageChange,
}: Props) {
  const [page, setPage] = useState<FileReaderPage | null>(null);
  const [number, setNumber] = useState(initialPage);
  const [positionLoaded, setPositionLoaded] = useState(
    mode !== 'reader' || initialPage !== undefined || !!source,
  );
  const [textMode, setTextMode] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [selection, setSelection] = useState<StudySource | null>(source ?? null);
  const [chatOpen, setChatOpen] = useState(false);
  const [cited, setCited] = useState<StudySource | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const locator = source?.locator;
  const quote = source?.quote;
  const shouldLoadPosition = mode === 'reader' && initialPage === undefined && !source;
  useEffect(() => {
    if (!shouldLoadPosition) {
      setPositionLoaded(true);
      return;
    }
    let active = true;
    setPositionLoaded(false);
    setNumber(undefined);
    void backend
      .invoke<ReaderPosition | null>('reader_progress', {
        projectId,
        kind: 'file',
        sourceId: fileId,
      })
      .then((saved) => {
        if (!active) return;
        setNumber(saved && saved.page > 0 ? saved.page : 1);
        setPositionLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setNumber(1);
        setPositionLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [projectId, fileId, shouldLoadPosition]);
  useEffect(() => {
    if (!positionLoaded) return;
    let active = true;
    setError('');
    setActionError('');
    setPage(null);
    void backend
      .invoke<FileReaderPage>('reader_file_page', {
        projectId,
        fileId,
        page: number,
        locator: number ? null : locator,
        quote: number ? null : quote,
      })
      .then((next) => {
        if (active) setPage(next);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [projectId, fileId, number, locator, quote, retry, positionLoaded]);
  useEffect(() => {
    if (page?.page) onPageChange?.(page.page);
  }, [page?.page, onPageChange]);
  const openOriginal = () => {
    setActionError('');
    void materialsApi.original(projectId, fileId).catch((e) => setActionError(String(e)));
  };
  const turnPage = (next: number) => {
    setSelection(null);
    setNumber(next);
    body.current?.scrollTo(0, 0);
    if (mode === 'reader') {
      void backend
        .invoke('set_reader_progress', {
          projectId,
          kind: 'file',
          sourceId: fileId,
          page: next,
          locator: 'page:' + next,
        })
        .catch(() => {});
    }
  };
  const pick = ({ locator, text }: Pick<ReaderBlock, 'locator' | 'text'>) => {
    const selected = text.trim();
    if (!selected) return;
    if (new TextEncoder().encode(selected).length > 8192) {
      setActionError('Select a shorter passage.');
      return;
    }
    setActionError('');
    setSelection({ kind: 'file', id: fileId, title, locator, quote: selected });
  };
  const capture = () => {
    const result = body.current && selectedPassage(body.current);
    if (result) pick({ locator: result.locator, text: result.quote });
  };
  const paged = page?.format === 'pdf' || page?.format === 'slides';
  const readable = !!page?.blocks.some((b) => b.text.trim());
  const unit = page?.format === 'slides' ? 'Slide' : 'Page';
  const printableText = !!page?.image?.lines.some((line) => line.text.trim());
  const askable = discuss && (readable || printableText) && mode !== 'citation';
  const openSource = (saved: StudySource) => {
    setActionError('');
    void materialsApi
      .open(projectId, undefined, saved)
      .then(setCited)
      .catch((e) => setActionError(String(e)));
  };
  const contents = (
    <>
      <div className="course-reader-toolbar">
        {page &&
          (mode === 'citation' ? (
            <div className="course-source-pages">
              <button
                type="button"
                className="button"
                disabled={page.page <= 1}
                onClick={() => turnPage(page.page - 1)}
              >
                Previous
              </button>
              <span>
                {unit} {page.page} of {page.pageCount}
              </span>
              <button
                type="button"
                className="button"
                disabled={page.page >= page.pageCount}
                onClick={() => turnPage(page.page + 1)}
              >
                Next
              </button>
            </div>
          ) : (
            <ReaderPagination data={page} go={turnPage} />
          ))}
        {askable && (
          <button type="button" className="button" aria-expanded={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
            <Icon name="message" />
            Ask Melly
          </button>
        )}
        {page && (
          <CoursePageNotes
            key={fileId + ':' + page.page}
            projectId={projectId}
            fileId={fileId}
            title={title}
            page={page}
            selection={selection}
          />
        )}
        {study && (
          <button
            type="button"
            className="button primary"
            disabled={studyBusy}
            onClick={() =>
              study(page && paged && readable ? { fileId, title, page: page.page } : { fileId, title })
            }
          >
            <Icon name="book" />
            {page && paged && readable ? 'Study this ' + unit.toLowerCase() : 'Study this file'}
          </button>
        )}
        <details className="course-reader-more">
          <summary className="button">
            <Icon name="more" />
            More
          </summary>
          <div className="course-reader-more-menu">
            {page?.format === 'pdf' && page.image && (
              <div className="reader-mode" aria-label="PDF display">
                <button type="button" aria-pressed={!textMode} onClick={() => setTextMode(false)}>
                  Page
                </button>
                <button type="button" aria-pressed={textMode} onClick={() => setTextMode(true)}>
                  Text
                </button>
              </div>
            )}
            <button type="button" className="button" onClick={openOriginal}>
              Open in Preview
            </button>
            {study && page && paged && readable && (
              <button
                type="button"
                className="button"
                disabled={studyBusy}
                onClick={() => study({ fileId, title })}
              >
                Study whole file
              </button>
            )}
            {indexingDetails && (
              <details className="course-indexing-details">
                <summary>Import details</summary>
                <p>{indexingDetails}</p>
              </details>
            )}
          </div>
        </details>
      </div>
      {error && (
        <div role="alert" className="course-reader-error">
          <p>{error}</p>
          <button className="button" onClick={() => setRetry((n) => n + 1)}>
            Try opening again
          </button>
        </div>
      )}
      {actionError && <p role="alert">{actionError}</p>}
      {!page && !error && <p role="status">Opening {title}…</p>}
      {source && !number && <blockquote className="course-source-quote">{source.quote}</blockquote>}
      {page?.anchorMissing && <p role="status">The saved passage could not be located in this version.</p>}
      {readingStatus && <p role="status">{readingStatus}</p>}
      {study && page && paged && !readable && (
        <p role="status">
          This page doesn’t have readable text yet. You can still read it or study other pages.
        </p>
      )}
      {page && (
        <>
          <div className={askable && chatOpen ? 'course-reading-spread' : 'course-reading-page'}>
            {askable && chatOpen && (
              <CourseReaderDiscussion
                fileId={fileId}
                page={paged ? page.page : undefined}
                unit={unit}
                selection={selection}
                clearSelection={() => setSelection(null)}
                openSource={openSource}
                selectionRequired={!readable}
              />
            )}
            <div className="course-source-body" ref={body} onPointerUp={capture} onKeyUp={capture}>
              <FilePageBody
                data={page}
                textMode={textMode}
                selection={selection}
                onSelect={pick}
                imageAlt={'Original page ' + page.page}
              />
            </div>
          </div>
          {cited && (
            <CourseDocument
              mode="citation"
              projectId={projectId}
              fileId={cited.id}
              title={cited.title}
              source={cited}
              close={() => setCited(null)}
            />
          )}
        </>
      )}
    </>
  );
  if (mode === 'citation')
    return (
      <Dialog title={title} onClose={close} className="course-source-dialog">
        {contents}
      </Dialog>
    );
  return (
    <section className={'course-document course-document-' + mode} aria-label={'Reading ' + title}>
      <div className="course-document-heading">
        {mode === 'reader' ? (
          <>
            <button className="button course-reader-back" type="button" onClick={close}>
              <Icon name="chevron" />
              Files
            </button>
            <h1>{title}</h1>
          </>
        ) : (
          <>
            <h2>{title}</h2>
            <button className="icon-button" type="button" onClick={close} aria-label="Close source">
              <Icon name="close" />
            </button>
          </>
        )}
      </div>
      {contents}
    </section>
  );
}
