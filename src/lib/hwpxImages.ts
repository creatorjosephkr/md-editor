import {
  extractMarkdownImageSources,
  inspectImageBinary,
  type HwpxEmbeddedImage,
} from './hwpx';
import { resolveLocalAssetUrl } from './markdown';

function decodeDataUri(dataUri: string): { bytes: Uint8Array<ArrayBuffer>; contentType: string } | null {
  const match = dataUri.match(/^data:([^;,]+)?((?:;[^;,]+)*?),(.*)$/i);
  if (!match) return null;
  const contentType = (match[1] ?? '').trim().toLowerCase();
  const params = match[2] ?? '';
  const payload = match[3] ?? '';
  const isBase64 = /;base64\b/i.test(params);

  try {
    if (isBase64) {
      const binary = atob(payload.replace(/\s+/g, ''));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      return { bytes, contentType };
    }
    const decoded = decodeURIComponent(payload);
    return { bytes: new TextEncoder().encode(decoded) as Uint8Array<ArrayBuffer>, contentType };
  } catch {
    return null;
  }
}

async function rasterizeToPng(
  bytes: Uint8Array,
  contentType: string,
): Promise<HwpxEmbeddedImage | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return null;
  }

  const mime = contentType || 'image/png';
  const blob = new Blob([new Uint8Array(bytes)], { type: mime });
  const objectUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to decode image'));
      el.src = objectUrl;
    });

    const widthPx = Math.max(1, img.naturalWidth || img.width || 300);
    const heightPx = Math.max(1, img.naturalHeight || img.height || 200);
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, widthPx, heightPx);
    const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!pngBlob) return null;

    const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
    return {
      data: pngBytes,
      ext: 'png',
      mimeType: 'image/png',
      widthPx,
      heightPx,
    };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function loadRawImageBytes(
  src: string,
  filePath?: string | null,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (/^data:image\//i.test(src)) {
    return decodeDataUri(src);
  }

  // Prefer Electron IPC for local files & CORS-free remote images
  if (typeof window !== 'undefined' && window.electronAPI?.readImageAsset) {
    try {
      const asset = await window.electronAPI.readImageAsset(src, filePath ?? null);
      if (asset && asset.bytes.length > 0) {
        return asset;
      }
    } catch {
      // Fall through to fetch
    }
  }

  // Fallback to browser/md-asset fetch
  try {
    const fetchUrl = resolveLocalAssetUrl(src, filePath);
    const response = await fetch(fetchUrl);
    if (!response.ok) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) return null;
    return {
      bytes,
      contentType: response.headers.get('content-type') ?? '',
    };
  } catch {
    return null;
  }
}

export async function collectHwpxImages(
  markdown: string,
  filePath?: string | null,
): Promise<Record<string, HwpxEmbeddedImage>> {
  const sources = extractMarkdownImageSources(markdown);
  if (sources.length === 0) return {};

  const entries = await Promise.all(
    sources.map(async (src): Promise<[string, HwpxEmbeddedImage] | null> => {
      const raw = await loadRawImageBytes(src, filePath);
      if (!raw) return null;

      // Native Hangul formats (PNG/JPG/GIF/BMP) with valid binary header dimensions
      const inspected = inspectImageBinary(raw.bytes);
      if (inspected) {
        return [
          src,
          {
            data: raw.bytes,
            ext: inspected.ext,
            mimeType: inspected.mimeType,
            widthPx: inspected.widthPx,
            heightPx: inspected.heightPx,
          },
        ];
      }

      // Convert WebP/SVG/AVIF or other browser-supported formats to PNG
      const rasterized = await rasterizeToPng(raw.bytes, raw.contentType);
      if (rasterized) {
        return [src, rasterized];
      }

      return null;
    }),
  );

  const map: Record<string, HwpxEmbeddedImage> = {};
  for (const item of entries) {
    if (item) {
      map[item[0]] = item[1];
    }
  }
  return map;
}
