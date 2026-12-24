import { useMemo } from 'react';
import { Download, ExternalLink, Sparkles, X } from 'lucide-react';
import { renderMarkdown } from '../lib/markdown';
import type { UiTheme } from '../types/document';
import type { UpdateInfo } from '../types/electron';

const DEVELOPER_BLOG_URL = 'https://blog.naver.com/josephk1010/224486952430';
const GITHUB_RELEASES_URL = 'https://github.com/creatorjosephkr/md-editor/releases';

interface UpdateModalProps {
  updateInfo: UpdateInfo;
  uiTheme: UiTheme;
  onDownload: (url: string) => void;
  onClose: () => void;
}

export function UpdateModal({ updateInfo, uiTheme, onDownload, onClose }: UpdateModalProps) {
  const renderedNotes = useMemo(
    () => renderMarkdown(updateInfo.releaseNotes),
    [updateInfo.releaseNotes],
  );

  const githubTargetUrl = updateInfo.releaseUrl || GITHUB_RELEASES_URL;

  return (
    <div className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-[2px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
        className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-start justify-between gap-3 border-b px-5 py-4"
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <div
              className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <Sparkles size={17} />
            </div>
            <div>
              <h2 id="update-modal-title" className="text-sm font-bold">
                새 버전 업데이트 안내 ({updateInfo.releaseTitle})
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                현재 버전 <code>v{updateInfo.currentVersion}</code> → 최신 버전{' '}
                <code className="font-semibold" style={{ color: 'var(--accent)' }}>
                  v{updateInfo.latestVersion}
                </code>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            title="닫기"
            className="cursor-pointer rounded-md p-1 transition-colors hover:bg-black/5"
            style={{ color: 'var(--text-muted)' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Release Notes */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div
            className={`md-doc theme-github${uiTheme === 'dark' ? ' is-dark' : ''}`}
            style={
              {
                '--doc-font-size': '13px',
                '--doc-line-height': '1.6',
              } as React.CSSProperties
            }
            dangerouslySetInnerHTML={{ __html: renderedNotes.html }}
          />
        </div>

        {/* Footer & Download Buttons */}
        <div
          className="space-y-3 border-t px-5 py-4"
          style={{
            backgroundColor: 'var(--bg-sidebar)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            다운로드 버튼을 누르면 브라우저에서 다운로드 페이지가 열리고, 원활한 설치를 위해 앱이 완전히 종료됩니다.
          </p>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition-colors hover:opacity-85"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-secondary)',
              }}
            >
              나중에
            </button>

            <button
              type="button"
              onClick={() => onDownload(DEVELOPER_BLOG_URL)}
              className="flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors hover:opacity-85"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <ExternalLink size={13} />
              <span>개발자 블로그 다운로드</span>
            </button>

            <button
              type="button"
              onClick={() => onDownload(githubTargetUrl)}
              className="flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              <Download size={13} />
              <span>GitHub Releases 다운로드</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
