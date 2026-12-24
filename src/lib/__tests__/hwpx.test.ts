import { describe, expect, it } from 'vitest';
import {
  buildHwpxArchive,
  extractMarkdownImageSources,
  inspectImageBinary,
} from '../hwpx';

// Minimal valid 1x1 PNG binary
const TINY_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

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

  it('extracts markdown and HTML image sources and embeds them into BinData and section0.xml', () => {
    const md = [
      '# 이미지 테스트',
      '',
      '![샘플](./sample.png)',
      '',
      '<img src="./sample.png" alt="중복" />',
      '',
      '![누락](./missing.png)',
    ].join('\n');

    expect(extractMarkdownImageSources(md)).toEqual(['./sample.png', './missing.png']);

    const inspected = inspectImageBinary(TINY_PNG);
    expect(inspected).toEqual({
      ext: 'png',
      mimeType: 'image/png',
      widthPx: 1,
      heightPx: 1,
    });

    const bytes = buildHwpxArchive({
      markdown: md,
      title: '이미지 테스트',
      images: {
        './sample.png': {
          data: TINY_PNG,
          ext: 'png',
          mimeType: 'image/png',
          widthPx: 800,
          heightPx: 400,
        },
      },
    });

    const entries = parseZipEntries(bytes);
    expect(entries.has('BinData/image1.png')).toBe(true);
    expect(entries.has('BinData/image2.png')).toBe(false); // deduplicated

    const contentHpf = entries.get('Contents/content.hpf')?.content ?? '';
    expect(contentHpf).toContain('id="image1" href="BinData/image1.png" media-type="image/png" isEmbeded="1"');

    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';
    expect(sectionXml).toContain('<hp:pic ');
    expect(sectionXml).toContain('binaryItemIDRef="image1"');
    expect(sectionXml).toContain('[이미지: 누락 (./missing.png)]');
  });

  it('preserves HTML tables containing images, text, colspan/rowspan, and blank lines', () => {
    const md = [
      '<table>',
      '  <thead>',
      '    <tr><th>항목</th><th colspan="2">내용</th></tr>',
      '  </thead>',
      '',
      '  <tbody>',
      '    <tr><td rowspan="2">묶음</td><td><img src="./pic.png" alt="사진" /></td><td>설명 <b>굵게</b></td></tr>',
      '    <tr><td>두번째</td><td>하단 텍스트</td></tr>',
      '  </tbody>',
      '</table>',
    ].join('\n');

    const bytes = buildHwpxArchive({
      markdown: md,
      title: '표 테스트',
      images: {
        './pic.png': {
          data: TINY_PNG,
          ext: 'png',
          mimeType: 'image/png',
          widthPx: 600,
          heightPx: 400,
        },
      },
    });

    const entries = parseZipEntries(bytes);
    expect(entries.has('BinData/image1.png')).toBe(true);

    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';
    const tblMatches = sectionXml.match(/<hp:tbl /g) ?? [];
    expect(tblMatches.length).toBe(1);
    expect(sectionXml).toContain('rowCnt="3" colCnt="3"');
    expect(sectionXml).toContain('colSpan="2" rowSpan="1"');
    expect(sectionXml).toContain('colSpan="1" rowSpan="2"');
    expect(sectionXml).toContain('<hp:pic ');
    expect(sectionXml).toContain('binaryItemIDRef="image1"');
    expect(sectionXml).toContain('설명 ');
    expect(sectionXml).toContain('굵게');
    expect(sectionXml).toContain('하단 텍스트');
    expect(sectionXml).toContain('<hp:outMargin left="0" right="0" top="0" bottom="0"/>');
  });

  it('keeps markdown pipe table rows intact and sizes row height for embedded images', () => {
    const md = [
      '| 항목 | 이미지 | 설명 |',
      '| --- | --- | --- |',
      '| 1 | ![a](./a.png) | 첫째 |',
      '| 2 | ![b](./b.png) | 둘째 |',
    ].join('\n');

    const bytes = buildHwpxArchive({
      markdown: md,
      images: {
        './a.png': { data: TINY_PNG, ext: 'png', mimeType: 'image/png', widthPx: 400, heightPx: 300 },
        './b.png': { data: TINY_PNG, ext: 'png', mimeType: 'image/png', widthPx: 400, heightPx: 200 },
      },
    });

    const entries = parseZipEntries(bytes);
    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';
    const tblMatches = sectionXml.match(/<hp:tbl /g) ?? [];
    expect(tblMatches.length).toBe(1);
    expect(sectionXml).toContain('rowCnt="3" colCnt="3"');
    expect(sectionXml).toContain('repeatHeader="1"');
    expect((sectionXml.match(/<hp:pic /g) ?? []).length).toBe(2);
    // Table height should be much larger than hardcoded 3 * 2400 = 7200 because rows contain tall images
    const tblHeightMatch = sectionXml.match(/<hp:tbl\b[^>]*>[\s\S]*?<hp:sz width="\d+" widthRelTo="ABSOLUTE" height="(\d+)"/);
    expect(Number(tblHeightMatch?.[1] ?? 0)).toBeGreaterThan(15000);
  });

  it('collapses empty <hp:tr/> rows created when rowSpan covers an entire trailing row', () => {
    const md = '<table><tr><th colspan="3" rowspan="2">■ 교과편성연계표</th></tr></table>';
    const bytes = buildHwpxArchive({ markdown: md });
    const entries = parseZipEntries(bytes);
    const sectionXml = entries.get('Contents/section0.xml')?.content ?? '';

    expect(sectionXml).toContain('rowCnt="1" colCnt="3"');
    expect(sectionXml).toContain('colSpan="3" rowSpan="1"');
    expect(sectionXml).toContain('repeatHeader="0"');
    expect(sectionXml).not.toContain('<hp:tr></hp:tr>');
    expect(sectionXml).not.toContain('<hp:tr/>');
  });
});
