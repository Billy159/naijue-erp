import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preparePhotoForUpload } from '../src/products/color-photo-client.ts';

function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collectSourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.test.ts') && !entry.endsWith('.test.tsx')) acc.push(full);
  }
  return acc;
}

test('preparePhotoForUpload prefers HTMLImageElement over createImageBitmap to avoid mobile EXIF black-bar rotation bugs', async () => {
  const g = globalThis as Record<string, any>;
  const prevDoc = g.document;
  const prevImage = g.Image;
  const prevCreateImageBitmap = g.createImageBitmap;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  let bitmapCalls = 0;
  let imageCalls = 0;
  let revokedUrl: string | null = null;
  let drawnDims: { w: number; h: number } | null = null;

  g.document = {
    createElement(tag: string) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            drawImage(_src: unknown, _x: number, _y: number, w: number, h: number) {
              drawnDims = { w, h };
            },
          };
        },
        toBlob(cb: (blob: Blob | null) => void) {
          cb(new Blob([new Uint8Array(1024)], { type: 'image/jpeg' }));
        },
      };
    },
  };
  g.Image = class FakeImage {
    naturalWidth = 3000;
    naturalHeight = 4000;
    width = 3000;
    height = 4000;
    onload: (() => void) | null = null;
    onerror: ((err?: unknown) => void) | null = null;
    set src(_v: string) {
      imageCalls++;
      queueMicrotask(() => this.onload?.());
    }
  };
  g.createImageBitmap = async () => {
    bitmapCalls++;
    return { width: 3000, height: 4000, close() {} };
  };
  URL.createObjectURL = () => 'blob:test-photo';
  URL.revokeObjectURL = (url: string) => { revokedUrl = url; };

  try {
    const bigFile = new File([new Uint8Array(700_000)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await preparePhotoForUpload(bigFile);
    assert.equal(result.mime, 'image/jpeg');
    assert.equal(imageCalls, 1);
    assert.equal(bitmapCalls, 0);
    assert.equal(revokedUrl, 'blob:test-photo');
    assert.deepEqual(drawnDims, { w: 1200, h: 1600 });
  } finally {
    g.document = prevDoc;
    g.Image = prevImage;
    g.createImageBitmap = prevCreateImageBitmap;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('preparePhotoForUpload falls back to createImageBitmap when HTMLImageElement decoding fails', async () => {
  const g = globalThis as Record<string, any>;
  const prevDoc = g.document;
  const prevImage = g.Image;
  const prevCreateImageBitmap = g.createImageBitmap;
  const prevCreateObjectURL = URL.createObjectURL;
  const prevRevokeObjectURL = URL.revokeObjectURL;

  let bitmapCalls = 0;
  let bitmapClosed = false;

  g.document = {
    createElement() {
      return {
        width: 0,
        height: 0,
        getContext() {
          return { drawImage() {} };
        },
        toBlob(cb: (blob: Blob | null) => void) {
          cb(new Blob([new Uint8Array(512)], { type: 'image/jpeg' }));
        },
      };
    },
  };
  g.Image = class FailingImage {
    onload: (() => void) | null = null;
    onerror: ((err?: unknown) => void) | null = null;
    set src(_v: string) {
      queueMicrotask(() => this.onerror?.(new Error('decode failed')));
    }
  };
  g.createImageBitmap = async () => {
    bitmapCalls++;
    return { width: 2000, height: 1500, close() { bitmapClosed = true; } };
  };
  URL.createObjectURL = () => 'blob:failing-photo';
  URL.revokeObjectURL = () => {};

  try {
    const bigFile = new File([new Uint8Array(700_000)], 'photo.jpg', { type: 'image/jpeg' });
    const result = await preparePhotoForUpload(bigFile);
    assert.equal(result.mime, 'image/jpeg');
    assert.equal(bitmapCalls, 1);
    assert.equal(bitmapClosed, true);
  } finally {
    g.document = prevDoc;
    g.Image = prevImage;
    g.createImageBitmap = prevCreateImageBitmap;
    URL.createObjectURL = prevCreateObjectURL;
    URL.revokeObjectURL = prevRevokeObjectURL;
  }
});

test('frontend source guard: never prioritize createImageBitmap ahead of HTMLImageElement for photo decoding', () => {
  const srcRoot = path.resolve(import.meta.dirname, '../src');
  const violations: string[] = [];
  for (const filePath of collectSourceFiles(srcRoot)) {
    const content = readFileSync(filePath, 'utf8');
    const bmIdx = content.indexOf('createImageBitmap(');
    if (bmIdx === -1) continue;
    const imgMatch = /\bnew\s+(?:window\.)?Image\s*\(/.exec(content);
    const imgIdx = imgMatch ? imgMatch.index : -1;
    if (imgIdx === -1 || bmIdx < imgIdx) {
      violations.push(path.relative(srcRoot, filePath));
    }
  }
  assert.deepEqual(
    violations,
    [],
    `Found createImageBitmap() prioritized ahead of HTMLImageElement (new Image()): ${violations.join(', ')}. Use HTMLImageElement first and fall back to createImageBitmap() to prevent Android/WeChat XWeb EXIF orientation black-bar corruption.`,
  );
});
