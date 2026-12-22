import { describe, expect, it } from 'vitest';
import { buildStandaloneHtmlDocument } from '../documentHtml';

describe('buildStandaloneHtmlDocument', () => {
  it('wraps rendered body in a UTF-8 HTML document with escaped title and theme class', () => {
    const html = buildStandaloneHtmlDocument({
      title: '테스트 <문서> & "가이드"',
      bodyHtml: '<h1>안녕하세요</h1><p>본문 내용</p>',
      docTheme: 'report',
      fontSize: 15,
      lineHeight: 1.8,
    });

    expect(html).toContain('<!doctype html>');
    expect(html).toContain('<meta charset="UTF-8" />');
    expect(html).toContain('<title>테스트 &lt;문서&gt; &amp; &quot;가이드&quot;</title>');
    expect(html).toContain('class="export-container md-doc theme-report"');
    expect(html).toContain('--doc-font-size: 15px; --doc-line-height: 1.8;');
    expect(html).toContain('<h1>안녕하세요</h1><p>본문 내용</p>');
  });
});
