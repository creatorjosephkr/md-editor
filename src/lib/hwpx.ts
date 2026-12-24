import MarkdownIt, { type Token } from 'markdown-it';
import type { FrontmatterData } from '../types/document';
import type { PrintSettings } from '../types/print';
import { parseFrontmatter } from './frontmatter';

export interface HwpxEmbeddedImage {
  data: Uint8Array;
  ext: 'png' | 'jpg' | 'gif' | 'bmp';
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/bmp';
  widthPx: number;
  heightPx: number;
}

export interface BuildHwpxOptions {
  markdown: string;
  title?: string;
  printSettings?: PrintSettings;
  images?: Record<string, HwpxEmbeddedImage>;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

interface InlineStyleState {
  bold: boolean;
  italic: boolean;
  strike: boolean;
  code: boolean;
  linkHref: string | null;
}

interface EmbeddedImageRun {
  imageId: string;
  widthPx: number;
  heightPx: number;
  alt: string;
}

interface StyledRun {
  text: string;
  charPrId: number;
  image?: EmbeddedImageRun;
}

interface RegisteredBinImage {
  id: string;
  ext: HwpxEmbeddedImage['ext'];
  mimeType: HwpxEmbeddedImage['mimeType'];
  data: Uint8Array;
  widthPx: number;
  heightPx: number;
}

interface ImageContext {
  sourceMap: Record<string, HwpxEmbeddedImage>;
  bySource: Map<string, RegisteredBinImage>;
  list: RegisteredBinImage[];
  nextPicId: number;
  maxWidthHwp: number;
  maxHeightHwp: number;
}

interface TableCellData {
  runs: StyledRun[];
  isHeader: boolean;
  align: 'left' | 'center' | 'right';
  colSpan?: number;
  rowSpan?: number;
}

interface TableData {
  rows: TableCellData[][];
  hasExplicitGrid?: boolean;
  colCount?: number;
}

// HWPUNIT conversion: 1 inch = 7200 HWPUNIT, 1 mm = 7200 / 25.4 ≈ 283.4646 HWPUNIT
// At 96 DPI: 1 px = 7200 / 96 = 75 HWPUNIT
const MM_TO_HWPUNIT = 7200 / 25.4;
const PX_TO_HWPUNIT = 75;

function mmToHwpUnit(mm: number): number {
  return Math.round(mm * MM_TO_HWPUNIT);
}

const IMG_TAG_REGEX = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;

function extractImgTagsFromHtml(html: string): Array<{ src: string; alt: string }> {
  const results: Array<{ src: string; alt: string }> = [];
  IMG_TAG_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMG_TAG_REGEX.exec(html)) !== null) {
    const src = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!src) continue;
    const altMatch = match[0].match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const alt = (altMatch?.[1] ?? altMatch?.[2] ?? '').trim() || '이미지';
    results.push({ src, alt });
  }
  return results;
}

export function extractMarkdownImageSources(markdown: string): string[] {
  const { body } = parseFrontmatter(markdown);
  const md = new MarkdownIt({ html: true, linkify: true, typographer: true, breaks: false });
  const tokens = md.parse(body, {});
  const seen = new Set<string>();
  const sources: string[] = [];

  const add = (src: string | null | undefined) => {
    const trimmed = src?.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    sources.push(trimmed);
  };

  const walk = (list: Token[] | null | undefined) => {
    if (!list) return;
    for (const token of list) {
      if (token.type === 'image') {
        const src = token.attrGet('src');
        if (src != null) add(String(src));
      } else if (token.type === 'html_inline' || token.type === 'html_block') {
        for (const img of extractImgTagsFromHtml(token.content)) {
          add(img.src);
        }
      }
      if (token.children) {
        walk(token.children);
      }
    }
  };

  walk(tokens);
  return sources;
}

export function inspectImageBinary(
  bytes: Uint8Array,
): {
  ext: HwpxEmbeddedImage['ext'];
  mimeType: HwpxEmbeddedImage['mimeType'];
  widthPx: number;
  heightPx: number;
} | null {
  if (bytes.length < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR width/height at offsets 16..23
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const widthPx = view.getUint32(16, false);
    const heightPx = view.getUint32(20, false);
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'png', mimeType: 'image/png', widthPx, heightPx };
    }
  }

  // GIF: "GIF87a" or "GIF89a"
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    const widthPx = view.getUint16(6, true);
    const heightPx = view.getUint16(8, true);
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'gif', mimeType: 'image/gif', widthPx, heightPx };
    }
  }

  // BMP: "BM"
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const widthPx = Math.abs(view.getInt32(18, true));
    const heightPx = Math.abs(view.getInt32(22, true));
    if (widthPx > 0 && heightPx > 0) {
      return { ext: 'bmp', mimeType: 'image/bmp', widthPx, heightPx };
    }
  }

  // JPEG: FF D8
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker >= 0xd0 && marker <= 0xd8) continue; // Standalone markers
      if (offset + 2 > bytes.length) break;
      const segLen = view.getUint16(offset, false);
      if (segLen < 2 || offset + segLen > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && offset + 7 < bytes.length) {
        const heightPx = view.getUint16(offset + 3, false);
        const widthPx = view.getUint16(offset + 5, false);
        if (widthPx > 0 && heightPx > 0) {
          return { ext: 'jpg', mimeType: 'image/jpeg', widthPx, heightPx };
        }
      }
      offset += segLen;
    }
  }

  return null;
}

function registerEmbeddedImage(src: string, imageCtx?: ImageContext): RegisteredBinImage | null {
  if (!imageCtx) return null;
  const key = src.trim();
  if (!key) return null;

  const existing = imageCtx.bySource.get(key);
  if (existing) return existing;

  const found = imageCtx.sourceMap[key];
  if (!found || found.data.length === 0) return null;

  const id = `image${imageCtx.list.length + 1}`;
  const entry: RegisteredBinImage = {
    id,
    ext: found.ext,
    mimeType: found.mimeType,
    data: found.data,
    widthPx: Math.max(1, Math.round(found.widthPx)),
    heightPx: Math.max(1, Math.round(found.heightPx)),
  };
  imageCtx.bySource.set(key, entry);
  imageCtx.list.push(entry);
  return entry;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

// --- Minimal spec-compliant ZIP writer (STORE method 0, valid CRC-32) ---
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function encodeUtf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function buildZipArchive(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encodeUtf8(entry.name);
    const data = entry.data;
    const checksum = crc32(data);
    const size = data.length;

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose bit flag (UTF-8)
    lv.setUint16(8, 0, true); // Compression method: 0 (STORE)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x21, true); // Mod date
    lv.setUint32(14, checksum, true); // CRC-32
    lv.setUint32(18, size, true); // Compressed size
    lv.setUint32(22, size, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true); // File name length
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    // Central directory header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central file header signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed to extract
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Compression method: 0 (STORE)
    cv.setUint16(12, 0, true); // Mod time
    cv.setUint16(14, 0x21, true); // Mod date
    cv.setUint32(16, checksum, true); // CRC-32
    cv.setUint32(20, size, true); // Compressed size
    cv.setUint32(24, size, true); // Uncompressed size
    cv.setUint16(28, nameBytes.length, true); // File name length
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // File comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal file attributes
    cv.setUint32(38, 0, true); // External file attributes
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);

  // End of central directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(4, 0, true); // Disk number
  ev.setUint16(6, 0, true); // Disk with central directory
  ev.setUint16(8, entries.length, true); // Entries on this disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, centralSize, true); // Size of central directory
  ev.setUint32(16, offset, true); // Offset of central directory
  ev.setUint16(20, 0, true); // Comment length

  const totalLength = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const part of localParts) {
    output.set(part, pos);
    pos += part.length;
  }
  for (const part of centralParts) {
    output.set(part, pos);
    pos += part.length;
  }
  output.set(eocd, pos);

  return output;
}

// --- Character & Paragraph property IDs in header.xml ---
const CHAR_PR = {
  NORMAL: 0,
  BOLD: 1,
  ITALIC: 2,
  BOLD_ITALIC: 3,
  STRIKE: 4,
  CODE_INLINE: 5,
  LINK: 6,
  MUTED: 7,
  H1: 8,
  H2: 9,
  H3: 10,
  H4: 11,
  H5: 12,
  H6: 13,
  CODE_BLOCK: 14,
  QUOTE: 15,
  TABLE_HEADER: 16,
  DOC_TITLE: 17,
} as const;

const PARA_PR = {
  NORMAL: 0,
  H1: 1,
  H2: 2,
  H3: 3,
  H4: 4,
  H5: 5,
  H6: 6,
  LIST_0: 7,
  LIST_1: 8,
  LIST_2: 9,
  QUOTE: 10,
  CODE_BLOCK: 11,
  TABLE_LEFT: 12,
  TABLE_CENTER: 13,
  TABLE_RIGHT: 14,
  HR: 15,
  DOC_META: 16,
} as const;

const BORDER_FILL = {
  NONE: 1,
  TABLE_CELL: 2,
  TABLE_HEADER: 3,
  CODE_BOX: 4,
  QUOTE_BOX: 5,
  HR_LINE: 6,
} as const;

function resolveInlineCharPr(style: InlineStyleState, baseCharPr: number): number {
  if (style.code) return CHAR_PR.CODE_INLINE;
  if (style.linkHref) return CHAR_PR.LINK;
  if (style.strike) return CHAR_PR.STRIKE;
  if (baseCharPr !== CHAR_PR.NORMAL) {
    return baseCharPr;
  }
  if (style.bold && style.italic) return CHAR_PR.BOLD_ITALIC;
  if (style.bold) return CHAR_PR.BOLD;
  if (style.italic) return CHAR_PR.ITALIC;
  return CHAR_PR.NORMAL;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m;
    })
    .replace(/&amp;/gi, '&');
}

function getHtmlAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = attrs.match(re);
  if (!match) return null;
  return decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? '');
}

function parseAlignFromAttrs(attrs: string): 'left' | 'center' | 'right' {
  const style = getHtmlAttr(attrs, 'style') ?? '';
  if (/text-align\s*:\s*center/i.test(style)) return 'center';
  if (/text-align\s*:\s*right/i.test(style)) return 'right';
  const align = (getHtmlAttr(attrs, 'align') ?? '').trim().toLowerCase();
  if (align === 'center') return 'center';
  if (align === 'right') return 'right';
  return 'left';
}

function parseHtmlInlineToRuns(
  html: string,
  baseCharPr: number = CHAR_PR.NORMAL,
  imageCtx?: ImageContext,
): StyledRun[] {
  const runs: StyledRun[] = [];
  const style: InlineStyleState = {
    bold: false,
    italic: false,
    strike: false,
    code: false,
    linkHref: null,
  };

  const pushText = (text: string, charPrId: number) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && !prev.image && prev.charPrId === charPrId) {
      prev.text += text;
    } else {
      runs.push({ text, charPrId });
    }
  };

  const pushImageOrFallback = (src: string, alt: string) => {
    const registered = registerEmbeddedImage(src, imageCtx);
    if (registered) {
      runs.push({
        text: '',
        charPrId: CHAR_PR.NORMAL,
        image: {
          imageId: registered.id,
          widthPx: registered.widthPx,
          heightPx: registered.heightPx,
          alt,
        },
      });
    } else {
      pushText(src ? `[이미지: ${alt} (${src})]` : `[이미지: ${alt}]`, CHAR_PR.MUTED);
    }
  };

  const tagRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const rawText = html.slice(lastIndex, match.index).replace(/\s+/g, ' ');
      const decoded = decodeHtmlEntities(rawText);
      if (decoded) {
        pushText(decoded, resolveInlineCharPr(style, baseCharPr));
      }
    }
    lastIndex = tagRegex.lastIndex;

    const fullTag = match[0];
    if (fullTag.startsWith('<!--')) continue;

    const isClosing = fullTag.startsWith('</');
    const tagName = (match[1] ?? '').toLowerCase();
    const attrs = match[2] ?? '';

    if (tagName === 'br') {
      pushText('\n', resolveInlineCharPr(style, baseCharPr));
    } else if (tagName === 'p' || tagName === 'div') {
      if (isClosing && runs.length > 0) {
        const last = runs[runs.length - 1];
        if (!last.image && !last.text.endsWith('\n')) {
          pushText('\n', resolveInlineCharPr(style, baseCharPr));
        }
      }
    } else if (tagName === 'strong' || tagName === 'b') {
      style.bold = !isClosing;
    } else if (tagName === 'em' || tagName === 'i') {
      style.italic = !isClosing;
    } else if (tagName === 's' || tagName === 'del' || tagName === 'strike') {
      style.strike = !isClosing;
    } else if (tagName === 'code') {
      style.code = !isClosing;
    } else if (tagName === 'a') {
      if (!isClosing) {
        style.linkHref = getHtmlAttr(attrs, 'href');
      } else {
        if (style.linkHref && /^https?:\/\//i.test(style.linkHref)) {
          pushText(` (${style.linkHref})`, CHAR_PR.MUTED);
        }
        style.linkHref = null;
      }
    } else if (tagName === 'img' && !isClosing) {
      const src = (getHtmlAttr(attrs, 'src') ?? '').trim();
      const alt = (getHtmlAttr(attrs, 'alt') ?? '').trim() || '이미지';
      if (src) {
        pushImageOrFallback(src, alt);
      }
    }
  }

  if (lastIndex < html.length) {
    const rawText = html.slice(lastIndex).replace(/\s+/g, ' ');
    const decoded = decodeHtmlEntities(rawText);
    if (decoded) {
      pushText(decoded, resolveInlineCharPr(style, baseCharPr));
    }
  }

  // Trim leading/trailing whitespace-only text
  while (runs.length > 0 && !runs[0].image) {
    runs[0].text = runs[0].text.replace(/^[\s\n]+/, '');
    if (!runs[0].text) runs.shift();
    else break;
  }
  while (runs.length > 0 && !runs[runs.length - 1].image) {
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/[\s\n]+$/, '');
    if (!runs[runs.length - 1].text) runs.pop();
    else break;
  }

  return runs;
}

function parseHtmlTableToTableData(html: string, imageCtx?: ImageContext): TableData | null {
  const rows: TableCellData[][] = [];
  let inHeaderSection = false;
  let currentRow: TableCellData[] | null = null;
  let currentCellAttrs = '';
  let currentCellTag: 'th' | 'td' | null = null;
  let currentCellStart = -1;
  let nestedTableDepth = 0;

  const tokenRegex = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(html)) !== null) {
    const fullTag = match[0];
    if (fullTag.startsWith('<!--')) continue;

    const isClosing = fullTag.startsWith('</');
    const tagName = (match[1] ?? '').toLowerCase();
    const attrs = match[2] ?? '';

    if (tagName === 'table') {
      if (!isClosing) nestedTableDepth += 1;
      else nestedTableDepth = Math.max(0, nestedTableDepth - 1);
      continue;
    }

    if (nestedTableDepth !== 1) continue;

    if (tagName === 'thead') {
      inHeaderSection = !isClosing;
    } else if (tagName === 'tbody' || tagName === 'tfoot') {
      if (!isClosing) inHeaderSection = false;
    } else if (tagName === 'tr') {
      if (!isClosing) {
        currentRow = [];
      } else {
        if (currentRow && currentRow.length > 0) {
          rows.push(currentRow);
        }
        currentRow = null;
      }
    } else if ((tagName === 'th' || tagName === 'td') && currentRow) {
      if (!isClosing) {
        currentCellTag = tagName;
        currentCellAttrs = attrs;
        currentCellStart = tokenRegex.lastIndex;
      } else if (currentCellTag === tagName && currentCellStart >= 0) {
        const innerHtml = html.slice(currentCellStart, match.index);
        const rawColSpan = Number.parseInt(getHtmlAttr(currentCellAttrs, 'colspan') ?? '1', 10);
        const rawRowSpan = Number.parseInt(getHtmlAttr(currentCellAttrs, 'rowspan') ?? '1', 10);
        const colSpan = Number.isFinite(rawColSpan) && rawColSpan > 1 ? rawColSpan : 1;
        const rowSpan = Number.isFinite(rawRowSpan) && rawRowSpan > 1 ? rawRowSpan : 1;
        const align = parseAlignFromAttrs(currentCellAttrs);
        const isHeader = inHeaderSection || tagName === 'th';
        const runs = parseHtmlInlineToRuns(innerHtml, CHAR_PR.NORMAL, imageCtx);

        currentRow.push({ runs, isHeader, align, colSpan, rowSpan });
        currentCellTag = null;
        currentCellStart = -1;
        currentCellAttrs = '';
      }
    }
  }

  if (rows.length === 0) return null;
  return { rows, hasExplicitGrid: true };
}

function inlineTokensToRuns(
  children: Token[] | null | undefined,
  baseCharPr: number = CHAR_PR.NORMAL,
  imageCtx?: ImageContext,
): StyledRun[] {
  if (!children || children.length === 0) return [];

  const runs: StyledRun[] = [];
  const style: InlineStyleState = {
    bold: false,
    italic: false,
    strike: false,
    code: false,
    linkHref: null,
  };

  const pushText = (text: string, charPrId: number) => {
    if (!text) return;
    const prev = runs[runs.length - 1];
    if (prev && !prev.image && prev.charPrId === charPrId) {
      prev.text += text;
    } else {
      runs.push({ text, charPrId });
    }
  };

  const pushImageOrFallback = (src: string, alt: string) => {
    const registered = registerEmbeddedImage(src, imageCtx);
    if (registered) {
      runs.push({
        text: '',
        charPrId: CHAR_PR.NORMAL,
        image: {
          imageId: registered.id,
          widthPx: registered.widthPx,
          heightPx: registered.heightPx,
          alt,
        },
      });
    } else {
      pushText(src ? `[이미지: ${alt} (${src})]` : `[이미지: ${alt}]`, CHAR_PR.MUTED);
    }
  };

  for (const child of children) {
    switch (child.type) {
      case 'text':
        pushText(child.content, resolveInlineCharPr(style, baseCharPr));
        break;
      case 'code_inline':
        pushText(child.content, CHAR_PR.CODE_INLINE);
        break;
      case 'softbreak':
        pushText(' ', resolveInlineCharPr(style, baseCharPr));
        break;
      case 'hardbreak':
        pushText('\n', resolveInlineCharPr(style, baseCharPr));
        break;
      case 'strong_open':
        style.bold = true;
        break;
      case 'strong_close':
        style.bold = false;
        break;
      case 'em_open':
        style.italic = true;
        break;
      case 'em_close':
        style.italic = false;
        break;
      case 's_open':
        style.strike = true;
        break;
      case 's_close':
        style.strike = false;
        break;
      case 'link_open': {
        const href = child.attrGet('href');
        style.linkHref = href != null ? String(href) : null;
        break;
      }
      case 'link_close':
        if (style.linkHref && /^https?:\/\//i.test(style.linkHref)) {
          pushText(` (${style.linkHref})`, CHAR_PR.MUTED);
        }
        style.linkHref = null;
        break;
      case 'image': {
        const alt = child.content || String(child.attrGet('alt') ?? '') || '이미지';
        const src = String(child.attrGet('src') ?? '');
        pushImageOrFallback(src, alt);
        break;
      }
      case 'html_inline': {
        const trimmed = child.content.trim();
        if (/^<br\s*\/?>$/i.test(trimmed)) {
          pushText('\n', resolveInlineCharPr(style, baseCharPr));
        } else if (/^<(strong|b)\b[^>]*>$/i.test(trimmed)) {
          style.bold = true;
        } else if (/^<\/(strong|b)>$/i.test(trimmed)) {
          style.bold = false;
        } else if (/^<(em|i)\b[^>]*>$/i.test(trimmed)) {
          style.italic = true;
        } else if (/^<\/(em|i)>$/i.test(trimmed)) {
          style.italic = false;
        } else if (/^<(s|del|strike)\b[^>]*>$/i.test(trimmed)) {
          style.strike = true;
        } else if (/^<\/(s|del|strike)>$/i.test(trimmed)) {
          style.strike = false;
        } else if (/^<code\b[^>]*>$/i.test(trimmed)) {
          style.code = true;
        } else if (/^<\/code>$/i.test(trimmed)) {
          style.code = false;
        } else if (/^<a\b([^>]*)>$/i.test(trimmed)) {
          const m = trimmed.match(/^<a\b([^>]*)>$/i);
          style.linkHref = m ? getHtmlAttr(m[1], 'href') : null;
        } else if (/^<\/a>$/i.test(trimmed)) {
          if (style.linkHref && /^https?:\/\//i.test(style.linkHref)) {
            pushText(` (${style.linkHref})`, CHAR_PR.MUTED);
          }
          style.linkHref = null;
        } else {
          for (const img of extractImgTagsFromHtml(child.content)) {
            pushImageOrFallback(img.src, img.alt);
          }
        }
        break;
      }
      default:
        if (child.content) {
          pushText(child.content, resolveInlineCharPr(style, baseCharPr));
        }
        break;
    }
  }

  return runs;
}

function computeScaledPictureSize(
  image: EmbeddedImageRun,
  maxWidthHwp: number,
  maxHeightHwp: number,
): { orgW: number; orgH: number; curW: number; curH: number } {
  const orgW = Math.max(75, Math.round(image.widthPx * PX_TO_HWPUNIT));
  const orgH = Math.max(75, Math.round(image.heightPx * PX_TO_HWPUNIT));
  const maxW = Math.max(2000, maxWidthHwp);
  const maxH = Math.max(2000, maxHeightHwp);

  let scale = 1;
  if (orgW > maxW) {
    scale = Math.min(scale, maxW / orgW);
  }
  if (orgH > maxH) {
    scale = Math.min(scale, maxH / orgH);
  }

  return {
    orgW,
    orgH,
    curW: Math.max(75, Math.round(orgW * scale)),
    curH: Math.max(75, Math.round(orgH * scale)),
  };
}

function buildPictureXml(
  image: EmbeddedImageRun,
  imageCtx: ImageContext,
  options: { maxWidthOverride?: number; maxHeightOverride?: number; inTableCell?: boolean } = {},
): string {
  const maxW = options.maxWidthOverride ?? imageCtx.maxWidthHwp;
  const maxH = options.maxHeightOverride ?? imageCtx.maxHeightHwp;
  const { orgW, orgH, curW, curH } = computeScaledPictureSize(image, maxW, maxH);
  const scaleX = Number((curW / orgW).toFixed(6));
  const scaleY = Number((curH / orgH).toFixed(6));
  const picId = imageCtx.nextPicId++;
  const instId = picId + 100000;
  const outMarginBottom = options.inTableCell ? 0 : 280;
  const outMarginTop = options.inTableCell ? 0 : 140;

  return (
    `<hp:pic id="${picId}" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${instId}" reverse="0">` +
    `<hp:offset x="0" y="0"/>` +
    `<hp:orgSz width="${orgW}" height="${orgH}"/>` +
    `<hp:curSz width="${curW}" height="${curH}"/>` +
    `<hp:flip horizontal="0" vertical="0"/>` +
    `<hp:rotationInfo angle="0" centerX="${Math.round(curW / 2)}" centerY="${Math.round(curH / 2)}" rotateimage="1"/>` +
    `<hp:renderingInfo>` +
    `<hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>` +
    `<hc:scaMatrix e1="${scaleX}" e2="0" e3="0" e4="0" e5="${scaleY}" e6="0"/>` +
    `<hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>` +
    `</hp:renderingInfo>` +
    `<hc:img binaryItemIDRef="${image.imageId}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/>` +
    `<hp:imgRect>` +
    `<hc:pt0 x="0" y="0"/>` +
    `<hc:pt1 x="${orgW}" y="0"/>` +
    `<hc:pt2 x="${orgW}" y="${orgH}"/>` +
    `<hc:pt3 x="0" y="${orgH}"/>` +
    `</hp:imgRect>` +
    `<hp:imgClip left="0" right="${orgW}" top="0" bottom="${orgH}"/>` +
    `<hp:inMargin left="0" right="0" top="0" bottom="0"/>` +
    `<hp:imgDim dimwidth="${orgW}" dimheight="${orgH}"/>` +
    `<hp:effects/>` +
    `<hp:sz width="${curW}" widthRelTo="ABSOLUTE" height="${curH}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="${outMarginTop}" bottom="${outMarginBottom}"/>` +
    `</hp:pic>`
  );
}

function buildRunXml(
  run: StyledRun,
  imageCtx?: ImageContext,
  options: { maxImageWidth?: number; maxImageHeight?: number; inTableCell?: boolean } = {},
): string {
  if (run.image && imageCtx) {
    const picXml = buildPictureXml(run.image, imageCtx, {
      maxWidthOverride: options.maxImageWidth,
      maxHeightOverride: options.maxImageHeight,
      inTableCell: options.inTableCell,
    });
    return `<hp:run charPrIDRef="${run.charPrId}">${picXml}<hp:t/></hp:run>`;
  }
  const lines = run.text.split('\n');
  if (lines.length === 1) {
    return `<hp:run charPrIDRef="${run.charPrId}"><hp:t>${escapeXml(run.text)}</hp:t></hp:run>`;
  }
  const inner = lines.map((line) => escapeXml(line)).join('<hp:lineBreak/>');
  return `<hp:run charPrIDRef="${run.charPrId}"><hp:t>${inner}</hp:t></hp:run>`;
}

function buildParagraphXml(
  paraId: number,
  paraPrId: number,
  runs: StyledRun[],
  options: {
    pageBreak?: boolean;
    secPrXml?: string;
    imageCtx?: ImageContext;
    maxImageWidth?: number;
    maxImageHeight?: number;
    inTableCell?: boolean;
  } = {},
): string {
  const pageBreakAttr = options.pageBreak ? '1' : '0';
  const secRun = options.secPrXml ?? '';
  const bodyRuns =
    runs.length > 0
      ? runs
          .map((run) =>
            buildRunXml(run, options.imageCtx, {
              maxImageWidth: options.maxImageWidth,
              maxImageHeight: options.maxImageHeight,
              inTableCell: options.inTableCell,
            }),
          )
          .join('')
      : `<hp:run charPrIDRef="${CHAR_PR.NORMAL}"><hp:t/></hp:run>`;

  return `<hp:p id="${paraId}" paraPrIDRef="${paraPrId}" styleIDRef="0" pageBreak="${pageBreakAttr}" columnBreak="0" merged="0">${secRun}${bodyRuns}</hp:p>`;
}

function buildTableXml(
  tableId: number,
  paraIdStart: number,
  table: TableData,
  contentWidth: number,
  imageCtx?: ImageContext,
): { xml: string; nextParaId: number } {
  const defaultRowHeight = 2400;
  const maxCellImageHeight = imageCtx
    ? Math.max(4000, Math.round(imageCtx.maxHeightHwp * 0.45))
    : 20000;

  interface PlacedCell {
    cell: TableCellData;
    rowAddr: number;
    colAddr: number;
    colSpan: number;
    rowSpan: number;
  }

  // Place cells onto a 2D occupancy grid so colspan/rowspan produce valid, non-overlapping HWPX coordinates
  const occupied: boolean[][] = [];
  const placedRows: PlacedCell[][] = [];
  let maxCols = 1;

  const ensureRow = (r: number) => {
    while (occupied.length <= r) occupied.push([]);
    while (placedRows.length <= r) placedRows.push([]);
  };

  for (let r = 0; r < table.rows.length; r += 1) {
    ensureRow(r);
    let c = 0;
    for (const rawCell of table.rows[r]) {
      while (occupied[r][c]) c += 1;
      const colSpan = Math.max(1, rawCell.colSpan ?? 1);
      const rowSpan = Math.max(1, rawCell.rowSpan ?? 1);

      for (let dr = 0; dr < rowSpan; dr += 1) {
        ensureRow(r + dr);
        for (let dc = 0; dc < colSpan; dc += 1) {
          occupied[r + dr][c + dc] = true;
        }
      }

      placedRows[r].push({ cell: rawCell, rowAddr: r, colAddr: c, colSpan, rowSpan });
      c += colSpan;
      if (c > maxCols) maxCols = c;
    }
  }

  const rowCnt = Math.max(1, placedRows.length);
  const colCnt = Math.max(1, maxCols);
  const colWidth = Math.max(2000, Math.floor(contentWidth / colCnt));
  const tableWidth = colWidth * colCnt;

  // Fill any trailing uncovered slots with empty cells so every row covers all columns
  for (let r = 0; r < rowCnt; r += 1) {
    ensureRow(r);
    for (let c = 0; c < colCnt; c += 1) {
      if (!occupied[r][c]) {
        occupied[r][c] = true;
        placedRows[r].push({
          cell: { runs: [], isHeader: false, align: 'left', colSpan: 1, rowSpan: 1 },
          rowAddr: r,
          colAddr: c,
          colSpan: 1,
          rowSpan: 1,
        });
      }
    }
    placedRows[r].sort((a, b) => a.colAddr - b.colAddr);
  }

  // Collapse completely empty rows (0 <hp:tc> cells, e.g. when rowSpan covers an entire row),
  // because Hancom Office / Viewer rejects empty <hp:tr/> as a read error.
  const keptRowIndices: number[] = [];
  for (let r = 0; r < placedRows.length; r += 1) {
    if (placedRows[r].length > 0) {
      keptRowIndices.push(r);
    }
  }
  const rowIndexMap = new Map<number, number>();
  keptRowIndices.forEach((oldIdx, newIdx) => rowIndexMap.set(oldIdx, newIdx));

  const finalRows: PlacedCell[][] = keptRowIndices.map((oldR) =>
    placedRows[oldR].map((placed) => {
      const newRowAddr = rowIndexMap.get(placed.rowAddr) ?? 0;
      let newRowSpan = 0;
      for (let dr = 0; dr < placed.rowSpan; dr += 1) {
        if (rowIndexMap.has(placed.rowAddr + dr)) {
          newRowSpan += 1;
        }
      }
      return {
        ...placed,
        rowAddr: newRowAddr,
        rowSpan: Math.max(1, newRowSpan),
      };
    }),
  );

  const finalRowCnt = Math.max(1, finalRows.length);

  // Compute row heights based on embedded images so rows don't clip or distort
  const rowHeights = new Array<number>(finalRowCnt).fill(defaultRowHeight);
  for (const row of finalRows) {
    for (const placed of row) {
      const cellMaxImgW = Math.max(1500, colWidth * placed.colSpan - 1100);
      let maxImgH = 0;
      for (const run of placed.cell.runs) {
        if (run.image) {
          const { curH } = computeScaledPictureSize(run.image, cellMaxImgW, maxCellImageHeight);
          if (curH > maxImgH) maxImgH = curH;
        }
      }
      if (maxImgH > 0) {
        const neededH = maxImgH + 560;
        const spanEnd = Math.min(finalRowCnt, placed.rowAddr + placed.rowSpan);
        const currentSpanH = rowHeights.slice(placed.rowAddr, spanEnd).reduce((a, b) => a + b, 0);
        if (neededH > currentSpanH) {
          rowHeights[spanEnd - 1] += neededH - currentSpanH;
        }
      }
    }
  }

  const totalTableHeight = rowHeights.reduce((a, b) => a + b, 0);
  const hasHeaderRow = finalRowCnt > 1 && finalRows[0].every((p) => p.cell.isHeader);
  let nextParaId = paraIdStart;

  const rowsXml = finalRows
    .map((row) => {
      const cellsXml = row
        .map((placed) => {
          const { cell, colAddr, rowAddr, colSpan, rowSpan } = placed;
          const borderFillId = cell.isHeader ? BORDER_FILL.TABLE_HEADER : BORDER_FILL.TABLE_CELL;
          const paraPrId =
            cell.align === 'center'
              ? PARA_PR.TABLE_CENTER
              : cell.align === 'right'
                ? PARA_PR.TABLE_RIGHT
                : PARA_PR.TABLE_LEFT;
          const runs = cell.isHeader
            ? cell.runs.map((r) => (r.image ? r : { ...r, charPrId: CHAR_PR.TABLE_HEADER }))
            : cell.runs;
          const cellWidth = colWidth * colSpan;
          const spanEnd = Math.min(finalRowCnt, rowAddr + rowSpan);
          const cellHeight = rowHeights.slice(rowAddr, spanEnd).reduce((a, b) => a + b, 0);
          const paraXml = buildParagraphXml(nextParaId++, paraPrId, runs, {
            imageCtx,
            maxImageWidth: Math.max(1500, cellWidth - 1100),
            maxImageHeight: maxCellImageHeight,
            inTableCell: true,
          });

          return (
            `<hp:tc name="" header="${cell.isHeader ? 1 : 0}" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="${borderFillId}">` +
            `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
            paraXml +
            `</hp:subList>` +
            `<hp:cellAddr colAddr="${colAddr}" rowAddr="${rowAddr}"/>` +
            `<hp:cellSpan colSpan="${colSpan}" rowSpan="${rowSpan}"/>` +
            `<hp:cellSz width="${cellWidth}" height="${cellHeight}"/>` +
            `<hp:cellMargin left="510" right="510" top="280" bottom="280"/>` +
            `</hp:tc>`
          );
        })
        .join('');

      return `<hp:tr>${cellsXml}</hp:tr>`;
    })
    .join('');

  const tblXml =
    `<hp:p id="${nextParaId++}" paraPrIDRef="${PARA_PR.NORMAL}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">` +
    `<hp:run charPrIDRef="${CHAR_PR.NORMAL}">` +
    `<hp:tbl id="${tableId}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="${hasHeaderRow ? 1 : 0}" rowCnt="${finalRowCnt}" colCnt="${colCnt}" cellSpacing="0" borderFillIDRef="${BORDER_FILL.TABLE_CELL}" noAdjust="0">` +
    `<hp:sz width="${tableWidth}" widthRelTo="ABSOLUTE" height="${totalTableHeight}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="280" bottom="400"/>` +
    `<hp:inMargin left="510" right="510" top="280" bottom="280"/>` +
    rowsXml +
    `</hp:tbl>` +
    `<hp:t/>` +
    `</hp:run>` +
    `</hp:p>`;

  return { xml: tblXml, nextParaId };
}

function getPageDimensions(printSettings?: PrintSettings): {
  width: number;
  height: number;
  landscape: 'WIDELY' | 'NARROWLY';
  marginTop: number;
  marginBottom: number;
  marginLeft: number;
  marginRight: number;
  contentWidth: number;
} {
  const paper = printSettings?.paperSize ?? 'A4';
  const baseMm =
    paper === 'Letter'
      ? { w: 215.9, h: 279.4 }
      : paper === 'Legal'
        ? { w: 215.9, h: 355.6 }
        : paper === 'B5'
          ? { w: 176, h: 250 }
          : { w: 210, h: 297 };

  const isLandscape = printSettings?.orientation === 'landscape';
  const widthMm = isLandscape ? baseMm.h : baseMm.w;
  const heightMm = isLandscape ? baseMm.w : baseMm.h;

  const marginTop = mmToHwpUnit(printSettings?.margins.top ?? 20);
  const marginBottom = mmToHwpUnit(printSettings?.margins.bottom ?? 20);
  const marginLeft = mmToHwpUnit(printSettings?.margins.left ?? 20);
  const marginRight = mmToHwpUnit(printSettings?.margins.right ?? 20);

  const width = mmToHwpUnit(widthMm);
  const height = mmToHwpUnit(heightMm);
  const contentWidth = Math.max(10000, width - marginLeft - marginRight);

  return {
    width,
    height,
    landscape: isLandscape ? 'NARROWLY' : 'WIDELY',
    marginTop,
    marginBottom,
    marginLeft,
    marginRight,
    contentWidth,
  };
}

function buildSecPrXml(dims: ReturnType<typeof getPageDimensions>): string {
  return (
    `<hp:run charPrIDRef="${CHAR_PR.NORMAL}">` +
    `<hp:secPr id="" textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" tabStopVal="4000" tabStopUnit="HWPUNIT" outlineShapeIDRef="0" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0">` +
    `<hp:grid lineGrid="0" charGrid="0" wonggojiFormat="0"/>` +
    `<hp:startNum pageStartsOn="BOTH" page="0" pic="0" tbl="0" equation="0"/>` +
    `<hp:visibility hideFirstHeader="0" hideFirstFooter="0" hideFirstMasterPage="0" border="SHOW_ALL" fill="SHOW_ALL" hideFirstPageNum="0" hideFirstEmptyLine="0" showLineNumber="0"/>` +
    `<hp:lineNumberShape restartType="0" countBy="0" distance="0" startNumber="0"/>` +
    `<hp:pagePr landscape="${dims.landscape}" width="${dims.width}" height="${dims.height}" gutterType="LEFT_ONLY">` +
    `<hp:margin header="2834" footer="2834" gutter="0" left="${dims.marginLeft}" right="${dims.marginRight}" top="${dims.marginTop}" bottom="${dims.marginBottom}"/>` +
    `</hp:pagePr>` +
    `<hp:footNotePr>` +
    `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>` +
    `<hp:noteLine length="-1" type="SOLID" width="0.12 mm" color="#000000"/>` +
    `<hp:noteSpacing betweenNotes="283" belowLine="567" aboveLine="850"/>` +
    `<hp:numbering type="CONTINUOUS" newNum="1"/>` +
    `<hp:placement place="EACH_COLUMN" beneathText="0"/>` +
    `</hp:footNotePr>` +
    `<hp:endNotePr>` +
    `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/>` +
    `<hp:noteLine length="14692344" type="SOLID" width="0.12 mm" color="#000000"/>` +
    `<hp:noteSpacing betweenNotes="0" belowLine="567" aboveLine="850"/>` +
    `<hp:numbering type="CONTINUOUS" newNum="1"/>` +
    `<hp:placement place="END_OF_DOCUMENT" beneathText="0"/>` +
    `</hp:endNotePr>` +
    `<hp:pageBorderFill type="BOTH" borderFillIDRef="${BORDER_FILL.NONE}" textBorder="PAPER" headerInside="0" footerInside="0" fillArea="PAPER">` +
    `<hp:offset left="1417" right="1417" top="1417" bottom="1417"/>` +
    `</hp:pageBorderFill>` +
    `</hp:secPr>` +
    `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>` +
    `</hp:run>`
  );
}

function buildFontFaceGroup(lang: string): string {
  return (
    `<hh:fontface lang="${lang}" fontCnt="2">` +
    `<hh:font id="0" face="맑은 고딕" type="TTF" isEmbedded="0"/>` +
    `<hh:font id="1" face="D2Coding" type="TTF" isEmbedded="0"/>` +
    `</hh:fontface>`
  );
}

function buildCharPrXml(
  id: number,
  height: number,
  options: {
    fontRef?: number;
    textColor?: string;
    shadeColor?: string;
    bold?: boolean;
    italic?: boolean;
    strike?: boolean;
    underline?: boolean;
  } = {},
): string {
  const fontRef = options.fontRef ?? 0;
  const textColor = options.textColor ?? '#1E293B';
  const shadeColor = options.shadeColor ?? 'none';
  const underlineType = options.underline ? 'BOTTOM' : 'NONE';
  const strikeShape = options.strike ? 'SOLID' : 'NONE';

  return (
    `<hh:charPr id="${id}" height="${height}" textColor="${textColor}" shadeColor="${shadeColor}" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="${BORDER_FILL.NONE}">` +
    `<hh:fontRef hangul="${fontRef}" latin="${fontRef}" hanja="${fontRef}" japanese="${fontRef}" other="${fontRef}" symbol="${fontRef}" user="${fontRef}"/>` +
    `<hh:ratio hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>` +
    `<hh:spacing hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>` +
    `<hh:relSz hangul="100" latin="100" hanja="100" japanese="100" other="100" symbol="100" user="100"/>` +
    `<hh:offset hangul="0" latin="0" hanja="0" japanese="0" other="0" symbol="0" user="0"/>` +
    (options.bold ? '<hh:bold/>' : '') +
    (options.italic ? '<hh:italic/>' : '') +
    `<hh:underline type="${underlineType}" shape="SOLID" color="${textColor}"/>` +
    `<hh:strikeout shape="${strikeShape}" color="${textColor}"/>` +
    `<hh:outline type="NONE"/>` +
    `<hh:shadow type="NONE" color="#C0C0C0" offsetX="10" offsetY="10"/>` +
    `</hh:charPr>`
  );
}

function buildParaPrXml(
  id: number,
  options: {
    align?: 'LEFT' | 'CENTER' | 'RIGHT' | 'JUSTIFY';
    lineSpacing?: number;
    left?: number;
    right?: number;
    intent?: number;
    prev?: number;
    next?: number;
    borderFillId?: number;
    keepWithNext?: boolean;
  } = {},
): string {
  const align = options.align ?? 'LEFT';
  const lineSpacing = options.lineSpacing ?? 160;
  const left = options.left ?? 0;
  const right = options.right ?? 0;
  const intent = options.intent ?? 0;
  const prev = options.prev ?? 0;
  const next = options.next ?? 400;
  const borderFillId = options.borderFillId ?? BORDER_FILL.NONE;
  const keepNext = options.keepWithNext ? 1 : 0;

  return (
    `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="1" suppressLineNumbers="0" checked="0">` +
    `<hh:align horizontal="${align}" vertical="BASELINE"/>` +
    `<hh:heading type="NONE" idRef="0" level="0"/>` +
    `<hh:breakSetting breakLatinWord="KEEP_WORD" breakNonLatinWord="KEEP_WORD" widowOrphan="0" keepWithNext="${keepNext}" keepLines="0" pageBreakBefore="0" lineWrap="BREAK"/>` +
    `<hh:autoSpacing eAsianEng="0" eAsianNum="0"/>` +
    `<hh:margin>` +
    `<hc:intent value="${intent}" unit="HWPUNIT"/>` +
    `<hc:left value="${left}" unit="HWPUNIT"/>` +
    `<hc:right value="${right}" unit="HWPUNIT"/>` +
    `<hc:prev value="${prev}" unit="HWPUNIT"/>` +
    `<hc:next value="${next}" unit="HWPUNIT"/>` +
    `</hh:margin>` +
    `<hh:lineSpacing type="PERCENT" value="${lineSpacing}" unit="HWPUNIT"/>` +
    `<hh:border borderFillIDRef="${borderFillId}" offsetLeft="0" offsetRight="0" offsetTop="0" offsetBottom="0" connect="1" ignoreMargin="0"/>` +
    `</hh:paraPr>`
  );
}

function buildHeaderXml(baseFontPt: number, lineHeightPercent: number): string {
  const baseH = Math.round(baseFontPt * 100);
  const charProperties = [
    buildCharPrXml(CHAR_PR.NORMAL, baseH),
    buildCharPrXml(CHAR_PR.BOLD, baseH, { bold: true }),
    buildCharPrXml(CHAR_PR.ITALIC, baseH, { italic: true }),
    buildCharPrXml(CHAR_PR.BOLD_ITALIC, baseH, { bold: true, italic: true }),
    buildCharPrXml(CHAR_PR.STRIKE, baseH, { strike: true, textColor: '#64748B' }),
    buildCharPrXml(CHAR_PR.CODE_INLINE, Math.round(baseH * 0.9), {
      fontRef: 1,
      textColor: '#0F172A',
      shadeColor: '#F1F5F9',
    }),
    buildCharPrXml(CHAR_PR.LINK, baseH, { textColor: '#2563EB', underline: true }),
    buildCharPrXml(CHAR_PR.MUTED, Math.round(baseH * 0.88), { textColor: '#64748B' }),
    buildCharPrXml(CHAR_PR.H1, Math.round(baseH * 1.9), { bold: true, textColor: '#0F172A' }),
    buildCharPrXml(CHAR_PR.H2, Math.round(baseH * 1.5), { bold: true, textColor: '#0F172A' }),
    buildCharPrXml(CHAR_PR.H3, Math.round(baseH * 1.28), { bold: true, textColor: '#0F172A' }),
    buildCharPrXml(CHAR_PR.H4, Math.round(baseH * 1.12), { bold: true, textColor: '#1E293B' }),
    buildCharPrXml(CHAR_PR.H5, Math.round(baseH * 1.04), { bold: true, textColor: '#334155' }),
    buildCharPrXml(CHAR_PR.H6, baseH, { bold: true, textColor: '#64748B' }),
    buildCharPrXml(CHAR_PR.CODE_BLOCK, Math.round(baseH * 0.88), { fontRef: 1, textColor: '#0F172A' }),
    buildCharPrXml(CHAR_PR.QUOTE, baseH, { textColor: '#475569' }),
    buildCharPrXml(CHAR_PR.TABLE_HEADER, baseH, { bold: true, textColor: '#0F172A' }),
    buildCharPrXml(CHAR_PR.DOC_TITLE, Math.round(baseH * 2.1), { bold: true, textColor: '#0F172A' }),
  ];

  const paraProperties = [
    buildParaPrXml(PARA_PR.NORMAL, { lineSpacing: lineHeightPercent, next: 500 }),
    buildParaPrXml(PARA_PR.H1, { lineSpacing: 140, prev: 1200, next: 600, keepWithNext: true }),
    buildParaPrXml(PARA_PR.H2, { lineSpacing: 140, prev: 1000, next: 500, keepWithNext: true }),
    buildParaPrXml(PARA_PR.H3, { lineSpacing: 145, prev: 800, next: 400, keepWithNext: true }),
    buildParaPrXml(PARA_PR.H4, { lineSpacing: 145, prev: 650, next: 350, keepWithNext: true }),
    buildParaPrXml(PARA_PR.H5, { lineSpacing: 150, prev: 500, next: 300, keepWithNext: true }),
    buildParaPrXml(PARA_PR.H6, { lineSpacing: 150, prev: 450, next: 250, keepWithNext: true }),
    buildParaPrXml(PARA_PR.LIST_0, { lineSpacing: lineHeightPercent, left: 1200, intent: -600, next: 250 }),
    buildParaPrXml(PARA_PR.LIST_1, { lineSpacing: lineHeightPercent, left: 2400, intent: -600, next: 220 }),
    buildParaPrXml(PARA_PR.LIST_2, { lineSpacing: lineHeightPercent, left: 3600, intent: -600, next: 200 }),
    buildParaPrXml(PARA_PR.QUOTE, {
      lineSpacing: lineHeightPercent,
      left: 1200,
      prev: 200,
      next: 400,
      borderFillId: BORDER_FILL.QUOTE_BOX,
    }),
    buildParaPrXml(PARA_PR.CODE_BLOCK, {
      lineSpacing: 135,
      left: 400,
      right: 400,
      prev: 0,
      next: 0,
      borderFillId: BORDER_FILL.CODE_BOX,
    }),
    buildParaPrXml(PARA_PR.TABLE_LEFT, { align: 'LEFT', lineSpacing: 140, prev: 0, next: 0 }),
    buildParaPrXml(PARA_PR.TABLE_CENTER, { align: 'CENTER', lineSpacing: 140, prev: 0, next: 0 }),
    buildParaPrXml(PARA_PR.TABLE_RIGHT, { align: 'RIGHT', lineSpacing: 140, prev: 0, next: 0 }),
    buildParaPrXml(PARA_PR.HR, {
      lineSpacing: 100,
      prev: 400,
      next: 400,
      borderFillId: BORDER_FILL.HR_LINE,
    }),
    buildParaPrXml(PARA_PR.DOC_META, { lineSpacing: 140, prev: 100, next: 500 }),
  ];

  const borderFills = [
    // 1: None
    `<hh:borderFill id="${BORDER_FILL.NONE}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:topBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `</hh:borderFill>`,
    // 2: Table cell
    `<hh:borderFill id="${BORDER_FILL.TABLE_CELL}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:rightBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:topBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:bottomBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `</hh:borderFill>`,
    // 3: Table header cell
    `<hh:borderFill id="${BORDER_FILL.TABLE_HEADER}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:rightBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:topBorder type="SOLID" width="0.12 mm" color="#CBD5E1"/>` +
      `<hh:bottomBorder type="SOLID" width="0.25 mm" color="#94A3B8"/>` +
      `<hc:fillBrush><hc:winBrush faceColor="#F1F5F9" hatchColor="#FFFFFF" alpha="0"/></hc:fillBrush>` +
      `</hh:borderFill>`,
    // 4: Code block box
    `<hh:borderFill id="${BORDER_FILL.CODE_BOX}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="SOLID" width="0.12 mm" color="#E2E8F0"/>` +
      `<hh:rightBorder type="SOLID" width="0.12 mm" color="#E2E8F0"/>` +
      `<hh:topBorder type="SOLID" width="0.12 mm" color="#E2E8F0"/>` +
      `<hh:bottomBorder type="SOLID" width="0.12 mm" color="#E2E8F0"/>` +
      `<hc:fillBrush><hc:winBrush faceColor="#F8FAFC" hatchColor="#FFFFFF" alpha="0"/></hc:fillBrush>` +
      `</hh:borderFill>`,
    // 5: Blockquote box (left accent border)
    `<hh:borderFill id="${BORDER_FILL.QUOTE_BOX}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="SOLID" width="0.7 mm" color="#94A3B8"/>` +
      `<hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:topBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:bottomBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hc:fillBrush><hc:winBrush faceColor="#F8FAFC" hatchColor="#FFFFFF" alpha="0"/></hc:fillBrush>` +
      `</hh:borderFill>`,
    // 6: Horizontal rule (bottom line)
    `<hh:borderFill id="${BORDER_FILL.HR_LINE}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">` +
      `<hh:slash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:backSlash type="NONE" Crooked="0" isCounter="0"/>` +
      `<hh:leftBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:rightBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:topBorder type="NONE" width="0.1 mm" color="#000000"/>` +
      `<hh:bottomBorder type="SOLID" width="0.25 mm" color="#CBD5E1"/>` +
      `</hh:borderFill>`,
  ];

  const langs = ['HANGUL', 'LATIN', 'HANJA', 'JAPANESE', 'OTHER', 'SYMBOL', 'USER'];

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<hh:head xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" version="1.4" secCnt="1">` +
    `<hh:beginNum page="1" footnote="1" endnote="1" pic="1" tbl="1" equation="1"/>` +
    `<hh:refList>` +
    `<hh:fontfaces itemCnt="${langs.length}">${langs.map(buildFontFaceGroup).join('')}</hh:fontfaces>` +
    `<hh:borderFills itemCnt="${borderFills.length}">${borderFills.join('')}</hh:borderFills>` +
    `<hh:charProperties itemCnt="${charProperties.length}">${charProperties.join('')}</hh:charProperties>` +
    `<hh:tabProperties itemCnt="1"><hh:tabPr id="0" autoTabLeft="0" autoTabRight="0"/></hh:tabProperties>` +
    `<hh:numberings itemCnt="1"><hh:numbering id="1" start="0"><hh:paraHead start="1" level="1" align="LEFT" useInstWidth="1" autoIndent="1" widthAdjust="0" textOffsetType="PERCENT" textOffset="50" numFormat="DIGIT" charPrIDRef="4294967295" checkable="0">^1.</hh:paraHead></hh:numbering></hh:numberings>` +
    `<hh:paraProperties itemCnt="${paraProperties.length}">${paraProperties.join('')}</hh:paraProperties>` +
    `<hh:styles itemCnt="1"><hh:style id="0" type="PARA" name="바탕글" engName="Normal" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="0" langID="1042" lockForm="0"/></hh:styles>` +
    `</hh:refList>` +
    `<hh:compatibleDocument targetProgram="HWP201X"><hh:layoutCompatibility/></hh:compatibleDocument>` +
    `<hh:docOption><hh:linkinfo path="" pageInherit="0" footnoteInherit="0"/></hh:docOption>` +
    `<hh:trackchageConfig flags="56"/>` +
    `</hh:head>`
  );
}

function appendFrontmatterParagraphs(
  frontmatter: FrontmatterData,
  pushParagraph: (paraPrId: number, runs: StyledRun[], pageBreak?: boolean) => void,
): void {
  if (frontmatter.title) {
    pushParagraph(PARA_PR.H1, [{ text: frontmatter.title, charPrId: CHAR_PR.DOC_TITLE }]);
  }
  if (frontmatter.description) {
    pushParagraph(PARA_PR.DOC_META, [{ text: frontmatter.description, charPrId: CHAR_PR.MUTED }]);
  }
  const metaParts: string[] = [];
  if (frontmatter.author) metaParts.push(`작성: ${frontmatter.author}`);
  if (frontmatter.date) metaParts.push(`날짜: ${frontmatter.date}`);
  if (frontmatter.tags && frontmatter.tags.length > 0) {
    metaParts.push(frontmatter.tags.map((tag) => `#${tag}`).join(' '));
  }
  if (metaParts.length > 0) {
    pushParagraph(PARA_PR.DOC_META, [{ text: metaParts.join('  |  '), charPrId: CHAR_PR.MUTED }]);
  }
}

function parseAlignFromToken(token: Token): 'left' | 'center' | 'right' {
  const style = String(token.attrGet('style') ?? '');
  if (/text-align\s*:\s*center/i.test(style)) return 'center';
  if (/text-align\s*:\s*right/i.test(style)) return 'right';
  return 'left';
}

function convertMarkdownToSection(
  markdown: string,
  dims: ReturnType<typeof getPageDimensions>,
  hrAsPageBreak: boolean,
  images?: Record<string, HwpxEmbeddedImage>,
): {
  sectionXml: string;
  plainText: string;
  frontmatter: FrontmatterData;
  binImages: RegisteredBinImage[];
} {
  const { data: frontmatter, body } = parseFrontmatter(markdown);
  const md = new MarkdownIt({
    html: true,
    linkify: true,
    typographer: true,
    breaks: false,
  });

  const tokens = md.parse(body, {});
  const blocks: string[] = [];
  const plainLines: string[] = [];
  const imageCtx: ImageContext = {
    sourceMap: images ?? {},
    bySource: new Map(),
    list: [],
    nextPicId: 200000,
    maxWidthHwp: dims.contentWidth,
    maxHeightHwp: Math.max(10000, dims.height - dims.marginTop - dims.marginBottom - 4000),
  };

  let nextParaId = 1;
  let nextTableId = 100000;
  let attachedSecPr = false;
  const secPrXml = buildSecPrXml(dims);

  const pushParagraph = (paraPrId: number, runs: StyledRun[], pageBreak = false) => {
    const useSecPr = !attachedSecPr;
    if (useSecPr) {
      attachedSecPr = true;
    }
    blocks.push(
      buildParagraphXml(nextParaId++, paraPrId, runs, {
        pageBreak,
        secPrXml: useSecPr ? secPrXml : undefined,
        imageCtx,
      }),
    );
    const text = runs.map((r) => (r.image ? `[이미지: ${r.image.alt}]` : r.text)).join('').trim();
    if (text) {
      plainLines.push(text);
    }
  };

  appendFrontmatterParagraphs(frontmatter, pushParagraph);

  const listStack: Array<{ type: 'ul' | 'ol'; counter: number }> = [];
  let blockquoteDepth = 0;
  let pendingPageBreak = false;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];

    if (token.type === 'heading_open') {
      const level = Math.min(6, Math.max(1, Number.parseInt(token.tag.slice(1), 10) || 1));
      const inlineToken = tokens[i + 1];
      const headingCharPr = [
        CHAR_PR.H1,
        CHAR_PR.H2,
        CHAR_PR.H3,
        CHAR_PR.H4,
        CHAR_PR.H5,
        CHAR_PR.H6,
      ][level - 1];
      const headingParaPr = [
        PARA_PR.H1,
        PARA_PR.H2,
        PARA_PR.H3,
        PARA_PR.H4,
        PARA_PR.H5,
        PARA_PR.H6,
      ][level - 1];
      const runs =
        inlineToken?.type === 'inline' ? inlineTokensToRuns(inlineToken.children, headingCharPr, imageCtx) : [];
      pushParagraph(headingParaPr, runs, pendingPageBreak);
      pendingPageBreak = false;
      i += 2; // skip inline + heading_close
      continue;
    }

    if (token.type === 'blockquote_open') {
      blockquoteDepth += 1;
      continue;
    }
    if (token.type === 'blockquote_close') {
      blockquoteDepth = Math.max(0, blockquoteDepth - 1);
      continue;
    }

    if (token.type === 'bullet_list_open') {
      listStack.push({ type: 'ul', counter: 0 });
      continue;
    }
    if (token.type === 'ordered_list_open') {
      const startAttr = token.attrGet('start');
      const startNum = startAttr != null ? Number.parseInt(String(startAttr), 10) || 1 : 1;
      listStack.push({ type: 'ol', counter: startNum - 1 });
      continue;
    }
    if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') {
      listStack.pop();
      continue;
    }

    if (token.type === 'list_item_open') {
      const top = listStack[listStack.length - 1];
      if (top) {
        top.counter += 1;
      }
      continue;
    }

    if (token.type === 'paragraph_open') {
      const inlineToken = tokens[i + 1];
      const baseCharPr = blockquoteDepth > 0 ? CHAR_PR.QUOTE : CHAR_PR.NORMAL;
      let runs = inlineToken?.type === 'inline' ? inlineTokensToRuns(inlineToken.children, baseCharPr, imageCtx) : [];

      if (listStack.length > 0) {
        const depth = Math.min(2, listStack.length - 1);
        const top = listStack[listStack.length - 1];
        const listParaPr = [PARA_PR.LIST_0, PARA_PR.LIST_1, PARA_PR.LIST_2][depth];

        // Check for GFM task list prefix "[ ] " or "[x] "
        let prefix = top.type === 'ol' ? `${top.counter}. ` : depth === 0 ? '• ' : depth === 1 ? '◦ ' : '▪ ';
        if (runs.length > 0 && !runs[0].image) {
          const taskMatch = runs[0].text.match(/^\[([ xX])\]\s+(.*)$/);
          if (taskMatch) {
            prefix = taskMatch[1].toLowerCase() === 'x' ? '☑ ' : '☐ ';
            runs = [{ ...runs[0], text: taskMatch[2] }, ...runs.slice(1)];
          }
        }

        runs = [{ text: prefix, charPrId: baseCharPr }, ...runs];
        pushParagraph(listParaPr, runs, pendingPageBreak);
      } else if (blockquoteDepth > 0) {
        pushParagraph(PARA_PR.QUOTE, runs, pendingPageBreak);
      } else {
        pushParagraph(PARA_PR.NORMAL, runs, pendingPageBreak);
      }
      pendingPageBreak = false;
      i += 2; // skip inline + paragraph_close
      continue;
    }

    if (token.type === 'fence' || token.type === 'code_block') {
      const codeLines = token.content.replace(/\r?\n$/, '').split(/\r?\n/);
      const lang = token.type === 'fence' ? token.info.trim().split(/\s+/)[0] : '';
      if (lang) {
        pushParagraph(PARA_PR.CODE_BLOCK, [{ text: `[${lang}]`, charPrId: CHAR_PR.MUTED }], pendingPageBreak);
        pendingPageBreak = false;
      }
      for (const line of codeLines) {
        pushParagraph(PARA_PR.CODE_BLOCK, [{ text: line || ' ', charPrId: CHAR_PR.CODE_BLOCK }], pendingPageBreak);
        pendingPageBreak = false;
      }
      continue;
    }

    if (token.type === 'hr') {
      if (hrAsPageBreak) {
        pendingPageBreak = true;
      } else {
        pushParagraph(PARA_PR.HR, [{ text: ' ', charPrId: CHAR_PR.NORMAL }], pendingPageBreak);
        pendingPageBreak = false;
      }
      continue;
    }

    if (token.type === 'html_block') {
      const trimmed = token.content.trim();
      if (/^(?:<!--\s*page-?break\s*-->|\\pagebreak|<div\s+class=["']page-break["']\s*>\s*<\/div>)$/i.test(trimmed)) {
        pendingPageBreak = true;
        continue;
      }

      // If this HTML block contains a <table> (even split across blank lines into subsequent html_blocks),
      // collect the full <table>...</table> markup and render it as a real HWPX table preserving text & images.
      if (/<table\b/i.test(trimmed)) {
        let htmlBuf = token.content;
        const countOpen = (s: string) => (s.match(/<table\b/gi) ?? []).length;
        const countClose = (s: string) => (s.match(/<\/table\s*>/gi) ?? []).length;
        let depth = countOpen(htmlBuf) - countClose(htmlBuf);

        while (depth > 0 && i + 1 < tokens.length) {
          const next = tokens[i + 1];
          if (next.type === 'html_block') {
            htmlBuf += `\n${next.content}`;
            depth += countOpen(next.content) - countClose(next.content);
            i += 1;
          } else if (next.type === 'inline') {
            htmlBuf += `\n${next.content}`;
            depth += countOpen(next.content) - countClose(next.content);
            i += 1;
          } else {
            i += 1;
          }
        }

        const parsedTable = parseHtmlTableToTableData(htmlBuf, imageCtx);
        if (parsedTable && parsedTable.rows.length > 0) {
          if (!attachedSecPr) {
            pushParagraph(PARA_PR.NORMAL, []);
          }
          const tableResult = buildTableXml(nextTableId++, nextParaId, parsedTable, dims.contentWidth, imageCtx);
          blocks.push(tableResult.xml);
          nextParaId = tableResult.nextParaId;
          for (const r of parsedTable.rows) {
            plainLines.push(
              r.map((c) => c.runs.map((run) => (run.image ? `[이미지: ${run.image.alt}]` : run.text)).join('')).join('\t'),
            );
          }
          pendingPageBreak = false;
          continue;
        }
      }

      // Generic HTML block (e.g. <p align="center"><img .../></p> or <div>text + img</div>)
      const runs = parseHtmlInlineToRuns(token.content, CHAR_PR.NORMAL, imageCtx);
      if (runs.length > 0) {
        pushParagraph(PARA_PR.NORMAL, runs, pendingPageBreak);
        pendingPageBreak = false;
      }
      continue;
    }

    if (token.type === 'table_open') {
      if (!attachedSecPr) {
        pushParagraph(PARA_PR.NORMAL, []);
      }
      const rows: TableCellData[][] = [];
      let currentRow: TableCellData[] = [];
      let inHeader = false;
      let j = i + 1;
      for (; j < tokens.length; j += 1) {
        const t = tokens[j];
        if (t.type === 'table_close') break;
        if (t.type === 'thead_open') inHeader = true;
        else if (t.type === 'thead_close') inHeader = false;
        else if (t.type === 'tr_open') currentRow = [];
        else if (t.type === 'tr_close') rows.push(currentRow);
        else if (t.type === 'th_open' || t.type === 'td_open') {
          const align = parseAlignFromToken(t);
          const cellInline = tokens[j + 1];
          const runs =
            cellInline?.type === 'inline' ? inlineTokensToRuns(cellInline.children, CHAR_PR.NORMAL, imageCtx) : [];
          currentRow.push({ runs, isHeader: inHeader || t.type === 'th_open', align });
          if (cellInline?.type === 'inline') {
            j += 1;
          }
        }
      }
      if (rows.length > 0) {
        const tableResult = buildTableXml(nextTableId++, nextParaId, { rows }, dims.contentWidth, imageCtx);
        blocks.push(tableResult.xml);
        nextParaId = tableResult.nextParaId;
        for (const r of rows) {
          plainLines.push(r.map((c) => c.runs.map((run) => run.text).join('')).join('\t'));
        }
      }
      i = j;
      continue;
    }
  }

  if (blocks.length === 0) {
    pushParagraph(PARA_PR.NORMAL, []);
  }

  const sectionXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<hs:sec xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/">` +
    blocks.join('') +
    `</hs:sec>`;

  return {
    sectionXml,
    plainText: plainLines.join('\n'),
    frontmatter,
    binImages: imageCtx.list,
  };
}

export function buildHwpxArchive({
  markdown,
  title,
  printSettings,
  images,
}: BuildHwpxOptions): Uint8Array<ArrayBuffer> {
  const dims = getPageDimensions(printSettings);
  const baseFontPt = printSettings ? Math.max(8, Math.min(20, Math.round(printSettings.fontSize * 0.72))) : 10;
  const lineHeightPercent = printSettings
    ? Math.max(110, Math.min(250, Math.round(printSettings.lineHeight * 100)))
    : 160;
  const hrAsPageBreak = printSettings?.hrAsPageBreak ?? false;

  const { sectionXml, plainText, frontmatter, binImages } = convertMarkdownToSection(
    markdown,
    dims,
    hrAsPageBreak,
    images,
  );
  const docTitle = title?.trim() || frontmatter.title?.trim() || '문서';
  const author = frontmatter.author?.trim() || '먹(Meok)';
  const description = frontmatter.description?.trim() || '';
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  const headerXml = buildHeaderXml(baseFontPt, lineHeightPercent);

  const versionXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" tagetApplication="WORDPROCESSOR" major="5" minor="1" micro="0" buildNumber="0" os="1" xmlVersion="1.4" application="Meok" appVersion="1.4.0"/>`;

  const containerXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf">` +
    `<ocf:rootfiles>` +
    `<ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/>` +
    `<ocf:rootfile full-path="Preview/PrvText.txt" media-type="text/plain"/>` +
    `</ocf:rootfiles>` +
    `</ocf:container>`;

  const manifestXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"/>`;

  const containerRdf =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/header.xml"/></rdf:Description>` +
    `<rdf:Description rdf:about="Contents/header.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#HeaderFile"/></rdf:Description>` +
    `<rdf:Description rdf:about=""><ns0:hasPart xmlns:ns0="http://www.hancom.co.kr/hwpml/2016/meta/pkg#" rdf:resource="Contents/section0.xml"/></rdf:Description>` +
    `<rdf:Description rdf:about="Contents/section0.xml"><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#SectionFile"/></rdf:Description>` +
    `<rdf:Description rdf:about=""><rdf:type rdf:resource="http://www.hancom.co.kr/hwpml/2016/meta/pkg#Document"/></rdf:Description>` +
    `</rdf:RDF>`;

  const binManifestItems = binImages
    .map(
      (img) =>
        `<opf:item id="${img.id}" href="BinData/${img.id}.${img.ext}" media-type="${img.mimeType}" isEmbeded="1"/>`,
    )
    .join('');

  const contentHpf =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<opf:package xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hp10="http://www.hancom.co.kr/hwpml/2016/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hhs="http://www.hancom.co.kr/hwpml/2011/history" xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" xmlns:hpf="http://www.hancom.co.kr/schema/2011/hpf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf/" version="" unique-identifier="" id="">` +
    `<opf:metadata>` +
    `<opf:title>${escapeXml(docTitle)}</opf:title>` +
    `<opf:language>ko</opf:language>` +
    `<opf:meta name="creator" content="text">${escapeXml(author)}</opf:meta>` +
    `<opf:meta name="subject" content="text">${escapeXml(description)}</opf:meta>` +
    `<opf:meta name="CreatedDate" content="text">${nowIso}</opf:meta>` +
    `<opf:meta name="ModifiedDate" content="text">${nowIso}</opf:meta>` +
    `</opf:metadata>` +
    `<opf:manifest>` +
    `<opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>` +
    `<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>` +
    `<opf:item id="settings" href="settings.xml" media-type="application/xml"/>` +
    binManifestItems +
    `</opf:manifest>` +
    `<opf:spine>` +
    `<opf:itemref idref="header" linear="yes"/>` +
    `<opf:itemref idref="section0" linear="yes"/>` +
    `</opf:spine>` +
    `</opf:package>`;

  const settingsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes" ?>\n` +
    `<ha:HWPApplicationSetting xmlns:ha="http://www.hancom.co.kr/hwpml/2011/app" xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0">` +
    `<ha:CaretPosition listIDRef="0" paraIDRef="0" pos="0"/>` +
    `</ha:HWPApplicationSetting>`;

  const binEntries: ZipEntry[] = binImages.map((img) => ({
    name: `BinData/${img.id}.${img.ext}`,
    data: img.data,
  }));

  return buildZipArchive([
    { name: 'mimetype', data: encodeUtf8('application/hwp+zip') },
    { name: 'version.xml', data: encodeUtf8(versionXml) },
    { name: 'META-INF/container.xml', data: encodeUtf8(containerXml) },
    { name: 'META-INF/manifest.xml', data: encodeUtf8(manifestXml) },
    { name: 'META-INF/container.rdf', data: encodeUtf8(containerRdf) },
    { name: 'Contents/header.xml', data: encodeUtf8(headerXml) },
    { name: 'Contents/section0.xml', data: encodeUtf8(sectionXml) },
    { name: 'Contents/content.hpf', data: encodeUtf8(contentHpf) },
    { name: 'settings.xml', data: encodeUtf8(settingsXml) },
    { name: 'Preview/PrvText.txt', data: encodeUtf8(plainText.slice(0, 4096)) },
    ...binEntries,
  ]);
}
