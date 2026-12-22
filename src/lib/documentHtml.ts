import type { DocumentTheme } from '../types/print';
import type { RenderedMarkdownResult } from './markdown';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function buildFrontmatterHtml(rendered: RenderedMarkdownResult): string {
  const { title, author, date, description, tags } = rendered.frontmatter;
  const hasAny = Boolean(title || author || date || description || (tags && tags.length > 0));
  if (!hasAny) return '';

  const parts: string[] = ['<header class="doc-frontmatter-card">'];
  if (title) {
    parts.push(`<div class="doc-frontmatter-title">${escapeHtml(title)}</div>`);
  }
  if (description) {
    parts.push(`<div style="margin-bottom:0.45em;font-size:0.92em;color:var(--doc-muted);">${escapeHtml(description)}</div>`);
  }
  if (author || date) {
    parts.push('<div class="doc-frontmatter-meta">');
    if (author) parts.push(`<span>작성: ${escapeHtml(author)}</span>`);
    if (date) parts.push(`<span>날짜: ${escapeHtml(date)}</span>`);
    parts.push('</div>');
  }
  if (tags && tags.length > 0) {
    parts.push('<div class="doc-frontmatter-tags">');
    for (const tag of tags) {
      parts.push(`<span class="doc-frontmatter-tag">#${escapeHtml(tag)}</span>`);
    }
    parts.push('</div>');
  }
  parts.push('</header>');
  return parts.join('');
}

export function buildDocumentHtmlFragment(rendered: RenderedMarkdownResult): string {
  return `${buildFrontmatterHtml(rendered)}${rendered.html}`;
}

export function resolveDocumentTitle(
  rendered: RenderedMarkdownResult,
  fallbackFileName: string,
): string {
  if (rendered.frontmatter.title?.trim()) {
    return rendered.frontmatter.title.trim();
  }
  const h1 = rendered.toc.find((item) => item.level === 1);
  if (h1?.text?.trim()) {
    return h1.text.trim();
  }
  return fallbackFileName.replace(/\.(md|markdown|mdx|txt)$/i, '') || '제목 없음';
}

function collectDocumentStyles(): string {
  if (typeof document === 'undefined' || !document.styleSheets) {
    return '';
  }

  const collected: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        const text = rule.cssText;
        if (
          text.includes('.md-doc') ||
          text.includes('.katex') ||
          text.includes('.hljs') ||
          text.includes('.doc-frontmatter') ||
          text.includes('.mermaid')
        ) {
          collected.push(text);
        }
      }
    } catch {
      // Skip cross-origin stylesheets that disallow cssRules access
    }
  }
  return collected.join('\n');
}

export interface StandaloneHtmlOptions {
  title: string;
  bodyHtml: string;
  docTheme: DocumentTheme;
  fontSize: number;
  lineHeight: number;
}

export function buildStandaloneHtmlDocument({
  title,
  bodyHtml,
  docTheme,
  fontSize,
  lineHeight,
}: StandaloneHtmlOptions): string {
  const embeddedStyles = collectDocumentStyles();

  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background-color: #ffffff;
      color: #1e293b;
      font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", "Segoe UI", sans-serif;
    }
    .export-container {
      max-width: 820px;
      margin: 40px auto;
      padding: 0 24px;
    }
    .copy-code-btn { display: none !important; }
${embeddedStyles}
  </style>
</head>
<body>
  <main class="export-container md-doc theme-${escapeHtml(docTheme)}" style="--doc-font-size: ${fontSize}px; --doc-line-height: ${lineHeight};">
    ${bodyHtml}
  </main>
</body>
</html>
`;
}
