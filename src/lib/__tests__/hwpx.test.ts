import { describe, expect, it } from 'vitest';
import { buildHwpxArchive } from '../hwpx';

function parseZipEntries(zip: Uint8Array): Map<string, { method: number; content: string }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, { method: number; content: string }>();

  let offset = 0;
  while (offset + 4 <= zip.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);

    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(zip.subarray(nameStart, nameStart + nameLen));
    const content = decoder.decode(zip.subarray(dataStart, dataStart + compSize));

    entries.set(name, { method, content });
    offset = dataStart + compSize;
  }

  return entries;
}

describe('buildHwpxArchive', () => {
  it('produces a valid HWPX zip package with uncompressed mimetype first', () => {
    const md = [
      '---',
      'title: 테스트 문서',
      'author: 홍길동',
      'date: 2026-12-24',
      'tags: [마크다운, 한글]',
      '---',
      '',
      '# 대제목',
      '',
      '일반 문단과 **굵은 글씨**, *기울임*, ~~취소선~~, `인라인 코드`, [링크](https://example.com).',
      '',
      '- 항목 1',
      '  - 하위 항목',
      '- [x] 완료된 할 일',
      '- [ ] 미완료 할 일',
      '',
      '> 인용문 텍스트',
      '',
      '```ts',
      'const x = 1 < 2 && 3 > 1;',
      '```',
      '',
      '| 이름 | 값 |',
      '| :--- | ---: |',
      '| A | 100 |',
    ].join('\n');

    const bytes = buildHwpxArchive({ markdown: md, title: '테스트 문서' });
    const entries = parseZipEntries(bytes);
    const keys = Array.from(entries.keys());

    expect(keys[0]).toBe('mimetype');
    expect(entries.get('mimetype')?.method).toBe(0);
    expect(entries.get('mimetype')?.content).toBe('application/hwp+zip');

    expect(entries.has('version.xml')).toBe(true);
    expect(entries.has('META-INF/container.xml')).toBe(true);
    expect(entries.has('Contents/header.xml')).toBe(true);
    expect(entries.has('Contents/section0.xml')).toBe(true);
    expect(entries.has('Contents/content.hpf')).toBe(true);
    expect(entries.has('settings.xml')).toBe(true);
    expect(entries.has('Preview/PrvText.txt')).toBe(true);

    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';
    expect(sectionXml).toContain('<hp:secPr');
    expect(sectionXml).toContain('테스트 문서');
    expect(sectionXml).toContain('대제목');
    expect(sectionXml).toContain('굵은 글씨');
    expect(sectionXml).toContain('☑ ');
    expect(sectionXml).toContain('☐ ');
    expect(sectionXml).toContain('const x = 1 &lt; 2 &amp;&amp; 3 &gt; 1;');
    expect(sectionXml).toContain('<hp:tbl');
    expect(sectionXml).toContain('100');

    const contentHpf = entries.get('Contents/content.hpf')?.content ?? '';
    expect(contentHpf).toContain('<opf:title>테스트 문서</opf:title>');
    expect(contentHpf).toContain('홍길동');
  });

  it('handles empty markdown safely with at least one section paragraph', () => {
    const bytes = buildHwpxArchive({ markdown: '' });
    const entries = parseZipEntries(bytes);
    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';

    expect(sectionXml).toContain('<hp:secPr');
    expect(sectionXml).toContain('<hp:p ');
  });
});
