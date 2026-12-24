import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { Check, Copy, FileCode2, FileText } from 'lucide-react';
import { buildDocumentHtmlFragment } from '../lib/documentHtml';
import type { RenderedMarkdownResult } from '../lib/markdown';
import { hydrateMermaidBlocks } from '../lib/mermaidRenderer';
import type { UiTheme } from '../types/document';
import type { DocumentTheme } from '../types/print';

export interface MarkdownPreviewHandle {
  scrollToHeading: (id: string) => void;
  setScrollRatio: (ratio: number) => void;
  selectAll: () => void;
  getRenderedHtml: () => string;
  getRenderedContent: () => { html: string; text: string };
}

interface MarkdownPreviewProps {
  rendered: RenderedMarkdownResult;
  docTheme: DocumentTheme;
  uiTheme: UiTheme;
  fontSize: number;
  lineHeight: number;
  copied?: boolean;
  onToggleTask: (line: number) => void;
  onScrollRatio?: (ratio: number) => void;
  onCopyPreview?: () => void;
  onExportHtml?: () => void;
  onExportHwpx?: () => void;
  onFocusPane?: () => void;
}

export const MarkdownPreview = forwardRef<MarkdownPreviewHandle, MarkdownPreviewProps>(
  function MarkdownPreview(
    {
      rendered,
      docTheme,
      uiTheme,
      fontSize,
      lineHeight,
      copied = false,
      onToggleTask,
      onScrollRatio,
      onCopyPreview,
      onExportHtml,
      onExportHwpx,
      onFocusPane,
    },
    ref,
  ) {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const contentRef = useRef<HTMLDivElement | null>(null);

    const documentHtml = useMemo(() => buildDocumentHtmlFragment(rendered), [rendered]);
    const markup = useMemo(() => ({ __html: documentHtml }), [documentHtml]);

    useEffect(() => {
      const container = contentRef.current;
      if (!container) return;
      void hydrateMermaidBlocks(container, uiTheme);
    }, [markup, uiTheme]);

    const selectAllInsidePreview = useCallback(() => {
      const container = contentRef.current;
      if (!container) return;
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(container);
      selection.removeAllRanges();
      selection.addRange(range);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        scrollToHeading(id: string) {
          const container = contentRef.current;
          if (!container) return;
          const target = Array.from(container.querySelectorAll<HTMLElement>('[id]')).find(
            (el) => el.id === id,
          );
          target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
        setScrollRatio(ratio: number) {
          const scroller = scrollRef.current;
          if (!scroller) return;
          const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          scroller.scrollTop = ratio * maxScroll;
        },
        selectAll() {
          selectAllInsidePreview();
        },
        getRenderedHtml() {
          return contentRef.current?.innerHTML ?? documentHtml;
        },
        getRenderedContent() {
          const container = contentRef.current;
          if (!container) {
            return { html: documentHtml, text: '' };
          }
          const clone = container.cloneNode(true) as HTMLElement;
          for (const btn of Array.from(clone.querySelectorAll('button[data-copy-code="true"]'))) {
            btn.remove();
          }
          return {
            html: clone.innerHTML,
            text: container.innerText,
          };
        },
      }),
      [documentHtml, selectAllInsidePreview],
    );

    const handleScroll = () => {
      const scroller = scrollRef.current;
      if (!scroller) return;
      const maxScroll = scroller.scrollHeight - scroller.clientHeight;
      if (maxScroll > 0) {
        onScrollRatio?.(scroller.scrollTop / maxScroll);
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        selectAllInsidePreview();
      }
    };

    const handleClick = async (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // 1. Task list checkbox toggle
      const checkbox = target.closest<HTMLInputElement>('input.task-list-checkbox');
      if (checkbox) {
        e.preventDefault();
        const lineStr = checkbox.getAttribute('data-source-line');
        const lineNum = lineStr ? Number.parseInt(lineStr, 10) : NaN;
        if (Number.isFinite(lineNum)) {
          onToggleTask(lineNum);
        }
        return;
      }

      // 2. Copy code block button
      const copyBtn = target.closest<HTMLButtonElement>('button[data-copy-code="true"]');
      if (copyBtn) {
        const wrapper = copyBtn.closest('.code-block-wrapper');
        const codeEl = wrapper?.querySelector('pre code');
        if (codeEl?.textContent) {
          try {
            await navigator.clipboard.writeText(codeEl.textContent);
            copyBtn.textContent = '복사됨 ✓';
            window.setTimeout(() => {
              copyBtn.textContent = '복사';
            }, 1500);
          } catch {
            // ignore clipboard errors
          }
        }
        return;
      }

      // 3. Links (internal heading anchors or external URLs)
      const anchor = target.closest<HTMLAnchorElement>('a[href]');
      if (anchor) {
        const href = anchor.getAttribute('href') ?? '';
        if (href.startsWith('#')) {
          e.preventDefault();
          const id = decodeURIComponent(href.slice(1));
          const container = contentRef.current;
          const heading = container
            ? Array.from(container.querySelectorAll<HTMLElement>('[id]')).find((el) => el.id === id)
            : null;
          heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          return;
        }
        if (/^(?:https?:|mailto:)/i.test(href)) {
          e.preventDefault();
          if (window.electronAPI) {
            void window.electronAPI.openExternal(href);
          } else {
            window.open(href, '_blank', 'noopener,noreferrer');
          }
        }
      }
    };

    return (
      <div className="flex h-full w-full flex-col overflow-hidden">
        {/* Preview Top Bar */}
        <div
          className="no-print flex items-center justify-between gap-2 border-b px-3 py-1 select-none"
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <span
            className="flex h-7 items-center text-[11px] font-semibold tracking-wide"
            style={{ color: 'var(--text-muted)' }}
          >
            미리보기
          </span>

          <div className="flex items-center gap-1.5">
            {onCopyPreview && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onCopyPreview}
                title="미리보기 내용 복사"
                className="flex h-7 cursor-pointer items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors hover:opacity-85"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: copied ? 'var(--accent)' : 'var(--border-subtle)',
                  color: copied ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                {copied ? <Check size={12} /> : <Copy size={12} />}
                <span>{copied ? '복사됨' : '복사'}</span>
              </button>
            )}

            {onExportHtml && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onExportHtml}
                title="UTF-8 HTML 파일로 내보내기"
                className="flex h-7 cursor-pointer items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors hover:opacity-85"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <FileCode2 size={12} />
                <span>HTML 내보내기</span>
              </button>
            )}

            {onExportHwpx && (
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onExportHwpx}
                title="한글 HWPX 파일로 내보내기"
                className="flex h-7 cursor-pointer items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors hover:opacity-85"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <FileText size={12} />
                <span>HWPX 내보내기</span>
              </button>
            )}
          </div>
        </div>

        {/* Scrollable Preview Area */}
        <div
          ref={scrollRef}
          tabIndex={0}
          onMouseDown={() => onFocusPane?.()}
          onFocus={() => onFocusPane?.()}
          onKeyDown={handleKeyDown}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto px-6 py-8 outline-none sm:px-10"
          style={{ backgroundColor: uiTheme === 'dark' ? '#131c2e' : '#ffffff' }}
        >
          <div
            ref={contentRef}
            onClick={handleClick}
            className={`md-doc theme-${docTheme}${uiTheme === 'dark' ? ' is-dark' : ''} mx-auto max-w-[820px]`}
            style={
              {
                '--doc-font-size': `${fontSize}px`,
                '--doc-line-height': String(lineHeight),
              } as React.CSSProperties
            }
            dangerouslySetInnerHTML={markup}
          />
        </div>
      </div>
    );
  },
);
