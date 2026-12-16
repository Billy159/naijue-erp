import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  combineAbortSignalsFallback,
  installBrowserCompat,
  type BrowserCompatEnvironment,
} from '../browser-compat.ts';
import { createAuthHttpClient } from '../authentication/http-client.ts';
import { createDeadlineContext } from './http-stream.ts';

const REPO_ROOT = process.cwd();

test('combineAbortSignalsFallback handles pre-aborted signals, first-to-abort propagation, and listener cleanup', () => {
  const preAborted = new AbortController();
  const reason = new Error('pre-aborted');
  preAborted.abort(reason);
  const live = new AbortController();
  const immediate = combineAbortSignalsFallback([live.signal, preAborted.signal]);
  assert.equal(immediate.aborted, true);
  assert.equal(immediate.reason, reason);

  const a = new AbortController();
  const b = new AbortController();
  let removed = 0;
  const origRemove = b.signal.removeEventListener.bind(b.signal);
  b.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
    removed++;
    return origRemove(...args);
  }) as AbortSignal['removeEventListener'];

  const combined = combineAbortSignalsFallback([a.signal, b.signal]);
  assert.equal(combined.aborted, false);
  let abortEvents = 0;
  combined.addEventListener('abort', () => { abortEvents++; });

  const firstReason = new Error('first-abort');
  a.abort(firstReason);
  assert.equal(combined.aborted, true);
  assert.equal(combined.reason, firstReason);
  assert.equal(abortEvents, 1);
  assert.equal(removed, 1, 'Aborting one input signal must detach listeners from remaining signals');

  b.abort(new Error('second-abort'));
  assert.equal(abortEvents, 1);
  assert.equal(combined.reason, firstReason);
});

test('installBrowserCompat installs all legacy browser shims onto a bare Chrome-86-like environment', async () => {
  class FakeSignal {}
  class FakeObject {}
  class FakeArray<T> extends Array<T> {}
  class FakeString extends String {}
  const fakeCrypto: { getRandomValues: (arr: Uint8Array) => Uint8Array; randomUUID?: () => string } = {
    getRandomValues(arr: Uint8Array) {
      for (let i = 0; i < arr.length; i++) arr[i] = (i * 17 + 3) & 0xff;
      return arr;
    },
  };

  // Strip inherited modern methods from prototype chain checks by using fresh own objects where appropriate.
  const bareArrayProto = Object.create(null) as Record<string, unknown>;
  const bareStringProto = Object.create(null) as Record<string, unknown>;
  const fakeEnv = {
    AbortSignal: FakeSignal,
    Object: FakeObject,
    Array: { prototype: bareArrayProto },
    String: { prototype: bareStringProto },
    structuredClone: undefined,
    crypto: fakeCrypto,
  } as unknown as BrowserCompatEnvironment;

  installBrowserCompat(fakeEnv);

  const anyFn = (FakeSignal as unknown as { any?: (signals: Iterable<AbortSignal>) => AbortSignal }).any;
  const timeoutFn = (FakeSignal as unknown as { timeout?: (ms: number) => AbortSignal }).timeout;
  assert.equal(typeof anyFn, 'function');
  assert.equal(typeof timeoutFn, 'function');

  const c1 = new AbortController();
  const c2 = new AbortController();
  const merged = anyFn!([c1.signal, c2.signal]);
  c2.abort('stop');
  assert.equal(merged.aborted, true);

  const timed = timeoutFn!(5);
  assert.equal(timed.aborted, false);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(timed.aborted, true);

  const hasOwn = (FakeObject as unknown as { hasOwn: (o: object, k: PropertyKey) => boolean }).hasOwn;
  assert.equal(hasOwn({ a: 1 }, 'a'), true);
  assert.equal(hasOwn({ a: 1 }, 'toString'), false);
  assert.equal(hasOwn(Object.create(null), 'x'), false);

  const at = bareArrayProto.at as <T>(this: readonly T[], index: number) => T | undefined;
  assert.equal(at.call(['a', 'b', 'c'], -1), 'c');
  assert.equal(at.call(['a', 'b', 'c'], 5), undefined);

  const findLast = bareArrayProto.findLast as <T>(this: readonly T[], fn: (v: T) => boolean) => T | undefined;
  const findLastIndex = bareArrayProto.findLastIndex as <T>(this: readonly T[], fn: (v: T) => boolean) => number;
  assert.equal(findLast.call([1, 2, 3, 2], x => x === 2), 2);
  assert.equal(findLastIndex.call([1, 2, 3, 2], x => x === 2), 3);

  const toSorted = bareArrayProto.toSorted as (this: readonly number[], cmp?: (a: number, b: number) => number) => number[];
  const original = [3, 1, 2];
  assert.deepEqual(toSorted.call(original, (a, b) => a - b), [1, 2, 3]);
  assert.deepEqual(original, [3, 1, 2]);

  const toReversed = bareArrayProto.toReversed as <T>(this: readonly T[]) => T[];
  assert.deepEqual(toReversed.call(original), [2, 1, 3]);
  assert.deepEqual(original, [3, 1, 2]);

  const toSpliced = bareArrayProto.toSpliced as <T>(this: readonly T[], s: number, d: number, ...items: T[]) => T[];
  assert.deepEqual(toSpliced.call(['a', 'b', 'c'], 1, 1, 'x', 'y'), ['a', 'x', 'y', 'c']);

  const withFn = bareArrayProto.with as <T>(this: readonly T[], i: number, v: T) => T[];
  assert.deepEqual(withFn.call(['a', 'b', 'c'], -1, 'z'), ['a', 'b', 'z']);
  assert.throws(() => withFn.call(['a'], 5, 'z'), RangeError);

  const strAt = bareStringProto.at as (this: string, index: number) => string | undefined;
  assert.equal(strAt.call('abc', -1), 'c');
  const replaceAll = bareStringProto.replaceAll as (this: string, s: string | RegExp, r: string) => string;
  assert.equal(replaceAll.call('a-b-a', 'a', 'x'), 'x-b-x');
  assert.equal(replaceAll.call('a1b2', /\d/g, '#'), 'a#b#');
  assert.throws(() => replaceAll.call('a1b2', /\d/, '#'), TypeError);

  assert.equal(typeof fakeEnv.structuredClone, 'function');
  const cyclic: { name: string; when: Date; tags: Set<string>; self?: unknown } = {
    name: 'legacy',
    when: new Date('2026-12-16T00:00:00.000Z'),
    tags: new Set(['a', 'b']),
  };
  cyclic.self = cyclic;
  const cloned = fakeEnv.structuredClone!(cyclic);
  assert.notEqual(cloned, cyclic);
  assert.equal(cloned.self, cloned);
  assert.equal(cloned.when.getTime(), cyclic.when.getTime());
  assert.deepEqual([...cloned.tags], ['a', 'b']);

  const protoInput = JSON.parse('{"__proto__":{"polluted":true},"ok":1}') as Record<string, unknown>;
  const protoCloned = fakeEnv.structuredClone!(protoInput);
  assert.equal(Object.getPrototypeOf(protoCloned), Object.prototype);
  assert.equal('polluted' in protoCloned, false);
  assert.equal(Object.prototype.hasOwnProperty.call(protoCloned, '__proto__'), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(protoCloned, '__proto__')?.value, { polluted: true });
  assert.equal(protoCloned.ok, 1);

  const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { a: 1 });
  const nullProtoCloned = fakeEnv.structuredClone!(nullProto);
  assert.equal(Object.getPrototypeOf(nullProtoCloned), null);
  assert.equal(nullProtoCloned.a, 1);

  assert.equal(typeof fakeCrypto.randomUUID, 'function');
  assert.match(fakeCrypto.randomUUID!(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  // Ensure FakeString unused reference warning does not arise.
  assert.ok(new FakeString('ok').length === 2);
});

test('auth HTTP client and deadline context succeed when native AbortSignal.any is missing (Windows 7 Chrome 109)', async () => {
  const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  Object.defineProperty(AbortSignal, 'any', { value: undefined, writable: true, configurable: true });
  try {
    const caller = new AbortController();
    const deadline = createDeadlineContext(caller.signal, 5_000, () => new Error('interrupted'));
    assert.equal(deadline.signal.aborted, false);
    caller.abort();
    assert.equal(deadline.signal.aborted, true);
    deadline.cleanup();

    const http = createAuthHttpClient({
      origin: 'https://synthetic.example',
      basePath: '/api',
      fetch: async () => new Response(JSON.stringify({ principal: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    assert.equal(await http.session(new AbortController().signal), null);
  } finally {
    if (originalAny) Object.defineProperty(AbortSignal, 'any', originalAny);
  }
});

test('regression guard: all production web entrypoints import browser-compat first and build target supports Chrome 109 / Chromium 86+', () => {
  const entries = [
    'apps/web/src/v2/bootstrap.tsx',
    'apps/web/src/v2/help-sales-bootstrap.tsx',
    'apps/web/src/mobile-photo/bootstrap.ts',
  ];
  for (const rel of entries) {
    const firstLine = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').trimStart().split('\n')[0]?.trim() ?? '';
    assert.equal(
      firstLine,
      "import '../browser-compat.ts';",
      `Production entrypoint ${rel} must import '../browser-compat.ts' on line 1 before any other module.`,
    );
  }

  const buildScript = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/build-production-host.mjs'), 'utf8');
  assert.doesNotMatch(
    buildScript,
    /target:\s*['"]es202[2-9]['"]/,
    'Production esbuild target must target legacy desktop browsers (<= chrome109), not raw es2022+.',
  );
  assert.match(
    buildScript,
    /target:\s*\[[^\]]*['"]chrome86['"]/,
    'Production esbuild target must explicitly include chrome86 compatibility.',
  );
});

test('regression guard: CSS rules must not combine :has() with plain selectors in the same comma-separated selector list', () => {
  const cssRoot = path.join(REPO_ROOT, 'apps/web/src/v2');
  const walk = (dir: string): string[] => {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...walk(full));
      else if (entry.isFile() && entry.name.endsWith('.css')) files.push(full);
    }
    return files;
  };
  for (const file of walk(cssRoot)) {
    const content = fs.readFileSync(file, 'utf8');
    // Match top-level selector lists before `{`
    const ruleRe = /([^{}@]+)\{/g;
    let match: RegExpExecArray | null;
    while ((match = ruleRe.exec(content)) !== null) {
      const selectorText = match[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim();
      if (!selectorText.includes(':has(')) continue;
      // Split by top-level commas (outside parentheses)
      const parts: string[] = [];
      let depth = 0;
      let start = 0;
      for (let i = 0; i < selectorText.length; i++) {
        const ch = selectorText[i];
        if (ch === '(') depth++;
        else if (ch === ')') depth = Math.max(0, depth - 1);
        else if (ch === ',' && depth === 0) {
          parts.push(selectorText.slice(start, i).trim());
          start = i + 1;
        }
      }
      parts.push(selectorText.slice(start).trim());
      if (parts.length > 1) {
        const someHas = parts.some(p => p.includes(':has('));
        const somePlain = parts.some(p => !p.includes(':has('));
        assert.equal(
          someHas && somePlain,
          false,
          `CSS rule in ${path.relative(REPO_ROOT, file)} mixes :has() with a plain selector (breaks legacy browsers): ${selectorText}`,
        );
      }
    }
  }
});
