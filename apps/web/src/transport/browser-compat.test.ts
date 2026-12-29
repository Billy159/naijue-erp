import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  combineAbortSignalsFallback,
  combineAbortSignalsWithCleanup,
  installBrowserCompat,
  type BrowserCompatEnvironment,
} from '../browser-compat.ts';
import { createAuthHttpClient } from '../authentication/http-client.ts';
import { createDeadlineContext } from './http-stream.ts';
import { fetchAllCandidates } from '../v2/pages/inventory/adapters.ts';
import { BoundedReadPool, runBoundedReads } from '../loading/bounded-read-pool.ts';

const REPO_ROOT = process.cwd();

function restoreProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else delete (target as Record<PropertyKey, unknown>)[key];
}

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

test('combineAbortSignalsWithCleanup and createDeadlineContext detach callerSignal listeners on dispose/cleanup without leaking', () => {
  const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  try {
    for (const mockedAny of [undefined, combineAbortSignalsFallback]) {
      Object.defineProperty(AbortSignal, 'any', { value: mockedAny, writable: true, configurable: true });

      const caller = new AbortController();
      const activeListeners = new Set<EventListenerOrEventListenerObject>();
      const origAdd = caller.signal.addEventListener.bind(caller.signal);
      const origRemove = caller.signal.removeEventListener.bind(caller.signal);
      caller.signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) => {
        if (type === 'abort' && listener) activeListeners.add(listener);
        return origAdd(type, listener as EventListenerOrEventListenerObject, options);
      }) as AbortSignal['addEventListener'];
      caller.signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
        if (type === 'abort' && listener) activeListeners.delete(listener);
        return origRemove(type, listener as EventListenerOrEventListenerObject, options);
      }) as AbortSignal['removeEventListener'];

      const inner = new AbortController();
      const { signal, dispose } = combineAbortSignalsWithCleanup([caller.signal, inner.signal]);
      assert.equal(signal.aborted, false);
      assert.equal(activeListeners.size, 1, 'fallback must attach one abort listener to callerSignal');
      dispose();
      dispose();
      assert.equal(activeListeners.size, 0, 'dispose() must immediately detach abort listener from callerSignal');

      const deadline = createDeadlineContext(caller.signal, 5_000, () => new Error('interrupted'));
      assert.equal(activeListeners.size, 1, 'createDeadlineContext attaches abort listener to callerSignal');
      deadline.cleanup();
      assert.equal(activeListeners.size, 0, 'deadline.cleanup() must detach abort listener from callerSignal');

      // Aborting caller after dispose/cleanup must not abort previously disposed signals.
      caller.abort(new Error('late-abort'));
      assert.equal(signal.aborted, false);
      assert.equal(deadline.signal.aborted, false);
    }
  } finally {
    restoreProperty(AbortSignal, 'any', originalAny);
  }
});

test('combineAbortSignalsFallback propagates abort reason with and without WeakRef and avoids closing over controller strongly', () => {
  const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  const originalWeakRef = Object.getOwnPropertyDescriptor(globalThis, 'WeakRef');
  try {
    Object.defineProperty(AbortSignal, 'any', { value: undefined, writable: true, configurable: true });

    // WeakRef-enabled path (Chrome 86-115 / Safari 14.5-17.3): controller stays alive via WeakMap while signal is referenced.
    const c1 = new AbortController();
    const c2 = new AbortController();
    const merged = combineAbortSignalsFallback([c1.signal, c2.signal]);
    const reason = new Error('weakref-reason');
    c1.abort(reason);
    assert.equal(merged.aborted, true);
    assert.equal(merged.reason, reason);

    // WeakRef-absent path (older Safari 14.0): strong listener fallback still works and cleans up remaining sources.
    Object.defineProperty(globalThis, 'WeakRef', { value: undefined, writable: true, configurable: true });
    const c3 = new AbortController();
    const c4 = new AbortController();
    let c4Removed = 0;
    const origRemove = c4.signal.removeEventListener.bind(c4.signal);
    c4.signal.removeEventListener = ((...args: Parameters<AbortSignal['removeEventListener']>) => {
      c4Removed++;
      return origRemove(...args);
    }) as AbortSignal['removeEventListener'];
    const legacyMerged = combineAbortSignalsFallback([c3.signal, c4.signal]);
    const legacyReason = new Error('no-weakref-reason');
    c3.abort(legacyReason);
    assert.equal(legacyMerged.aborted, true);
    assert.equal(legacyMerged.reason, legacyReason);
    assert.equal(c4Removed, 1);

    // Structural guard: createWeakAbortListener must only reference WeakRef, never a strong AbortController binding.
    const compatSource = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/browser-compat.ts'), 'utf8');
    const weakFnMatch = compatSource.match(/function createWeakAbortListener[\s\S]*?return \{ onAbort, dispose \};\n\}/);
    assert.ok(weakFnMatch, 'createWeakAbortListener helper must exist');
    assert.doesNotMatch(weakFnMatch[0], /\bcontroller\b/, 'WeakRef abort handler must not capture controller strongly');
  } finally {
    restoreProperty(AbortSignal, 'any', originalAny);
    restoreProperty(globalThis, 'WeakRef', originalWeakRef);
  }
});

test('installBrowserCompat installs all legacy browser shims onto a bare Chrome-86-like environment', async () => {
  class FakeSignal {
    aborted = false;
    listeners: ((this: FakeSignal) => void)[] = [];
    addEventListener(_type: string, listener: EventListenerOrEventListenerObject) { this.listeners.push(listener as (this: FakeSignal) => void); }
    removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) { this.listeners = this.listeners.filter(item => item !== listener); }
  }
  class FakeController {
    signal = new FakeSignal();
    abort(reason?: unknown) {
      if (this.signal.aborted) return;
      this.signal.aborted = true;
      (this.signal as unknown as { nativeReason?: unknown }).nativeReason = reason;
      for (const listener of [...this.signal.listeners]) listener.call(this.signal);
    }
  }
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
    AbortController: FakeController as unknown as typeof AbortController,
    AbortSignal: FakeSignal as unknown as typeof AbortSignal,
    Object: FakeObject,
    Array: { prototype: bareArrayProto },
    String: { prototype: bareStringProto },
    structuredClone: undefined,
    crypto: fakeCrypto,
  } as unknown as BrowserCompatEnvironment;

  installBrowserCompat(fakeEnv);

  const FakeSignalCtor = FakeSignal as unknown as typeof AbortSignal & { abort?: (reason?: unknown) => AbortSignal };
  const anyFn = FakeSignalCtor.any;
  const timeoutFn = FakeSignalCtor.timeout;
  assert.equal(typeof anyFn, 'function');
  assert.equal(typeof timeoutFn, 'function');
  assert.equal(typeof FakeSignalCtor.abort, 'function');
  const active = new FakeController().signal as unknown as AbortSignal;
  assert.equal(active.reason, undefined);
  assert.doesNotThrow(() => active.throwIfAborted());
  const zeroController = new FakeController();
  (zeroController as unknown as AbortController).abort(0);
  assert.equal((zeroController.signal as unknown as AbortSignal).reason, 0);
  assert.throws(() => (zeroController.signal as unknown as AbortSignal).throwIfAborted(), value => value === 0);
  const nullSignal = FakeSignalCtor.abort!(null);
  assert.ok(nullSignal instanceof FakeSignal, 'AbortSignal.abort must use env.AbortController');
  assert.equal(nullSignal.reason, null);
  const defaultSignal = FakeSignalCtor.abort!();
  assert.ok(defaultSignal instanceof FakeSignal);
  assert.equal((defaultSignal.reason as Error).name, 'AbortError');
  assert.equal(defaultSignal.reason, defaultSignal.reason, 'reason getter returns stable error instance');
  const before = (FakeController.prototype as unknown as { abort: Function }).abort;
  installBrowserCompat(fakeEnv);
  assert.equal((FakeController.prototype as unknown as { abort: Function }).abort, before, 'reinstall must not wrap abort repeatedly');

  // Frozen/non-writable AbortController.prototype must not crash installBrowserCompat.
  class FrozenSignal { aborted = false; }
  class FrozenController { signal = new FrozenSignal(); abort() { this.signal.aborted = true; } }
  Object.freeze(FrozenController.prototype);
  assert.doesNotThrow(() => installBrowserCompat({
    AbortSignal: FrozenSignal as unknown as typeof AbortSignal,
    AbortController: FrozenController as unknown as typeof AbortController,
  }));

  const c1 = new FakeController();
  const c2 = new FakeController();
  const merged = anyFn!([c1.signal as unknown as AbortSignal, c2.signal as unknown as AbortSignal]);
  c2.abort('stop');
  assert.equal(merged.aborted, true);
  assert.equal(merged.reason, 'stop');
  c2.abort('later');
  assert.equal((c2.signal as unknown as AbortSignal).reason, 'stop', 'first abort reason is immutable');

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

test('legacy Chromium 86-99 bounded reads require throwIfAborted compatibility and preserve abort reasons', async () => {
  const originalAny = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
  const originalThrow = Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'throwIfAborted');
  try {
    Object.defineProperty(AbortSignal, 'any', { value: undefined, configurable: true, writable: true });
    Object.defineProperty(AbortSignal.prototype, 'throwIfAborted', { value: undefined, configurable: true, writable: true });
    const data = Array.from({ length: 45 }, (_, index) => ({ id: `candidate-${index + 1}` }));
    const reader = { readCandidates: async ({ parameters }: { parameters: { page: number } }) => ({
      items: data.slice((parameters.page - 1) * 20, parameters.page * 20), exactTotal: 45,
    }) };
    const scope = { identity: 'test', routeInstanceId: 'test' } as never;
    await assert.rejects(fetchAllCandidates(reader as never, 'color', scope, new AbortController().signal), TypeError);

    installBrowserCompat();
    const candidates = await fetchAllCandidates(reader as never, 'color', scope, new AbortController().signal);
    assert.deepEqual(candidates.map(candidate => candidate.id), data.map(candidate => candidate.id));
    assert.deepEqual(await runBoundedReads([1, 2, 3], new AbortController().signal, async value => value * 2), [2, 4, 6]);
    const pool = new BoundedReadPool();
    assert.equal(await pool.read(new AbortController().signal, async () => 'ok'), 'ok');
    const reason = new Error('cancelled');
    const controller = new AbortController();
    controller.abort(reason);
    await assert.rejects(runBoundedReads([1], controller.signal, async value => value), error => error === reason);
    await assert.rejects(pool.read(controller.signal, async () => 'never'), error => error === reason);
  } finally {
    restoreProperty(AbortSignal, 'any', originalAny);
    restoreProperty(AbortSignal.prototype, 'throwIfAborted', originalThrow);
  }
});

test('static guard: production source must avoid unsupported post-Chrome-86 APIs and compatibility shims stay guarded', () => {
  const srcRoot = path.join(REPO_ROOT, 'apps/web/src');
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name) || entry.name === 'browser-compat.ts') return [];
    return [full];
  });
  const forbidden = [
    /\bObject\.groupBy\s*\(/,
    /\bMap\.groupBy\s*\(/,
    /\bPromise\.withResolvers\s*\(/,
    /\bURL\.canParse\s*\(/,
    /\bResponse\.json\s*\(/,
    /\bArray\.fromAsync\s*\(/,
    /\bnew\s+DecompressionStream\s*\(/,
  ];
  const files = walk(srcRoot);
  assert.ok(files.length > 100, `Expected static guard to scan >100 production web files, got ${files.length}`);
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const pattern of forbidden) assert.doesNotMatch(source, pattern,
      `${path.relative(REPO_ROOT, file)} uses an unshimmed post-Chrome-86 API; add a guarded browser-compat shim before use.`);
    if (/\bnew\s+CompressionStream\s*\(/.test(source)) {
      assert.match(
        source,
        /typeof\s+(?:globalThis\.)?(?:CompressionStream|CS)\s*[!=]==?\s*['"]function['"]/,
        `${path.relative(REPO_ROOT, file)} uses CompressionStream without feature detection (breaks legacy browsers).`,
      );
    }
  }
  const compat = fs.readFileSync(path.join(srcRoot, 'browser-compat.ts'), 'utf8');
  for (const api of ['throwIfAborted', 'reason', 'SignalCtor.any', 'SignalCtor.timeout', 'SignalCtor.abort']) {
    assert.ok(compat.includes(api), `browser-compat.ts must explicitly guard and shim ${api}.`);
  }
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
    restoreProperty(AbortSignal, 'any', originalAny);
  }
});

test('regression guard: all production web entrypoints import browser-compat first and build target supports Chrome 109 / Chromium 86+', () => {
  const entries = [
    'apps/web/src/v2/bootstrap.tsx',
    'apps/web/src/v2/help-sales-bootstrap.tsx',
    'apps/web/src/mobile-photo/bootstrap.ts',
    'apps/web/src/buying-scout-mobile/bootstrap.ts',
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

test('regression guard: legacy CSS compat for @container fallbacks, :is() expansion, and :not() single-arg in filters/Batch/pages', () => {
  const walkCss = (dir: string): string[] => {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) files.push(...walkCss(full));
      else if (entry.isFile() && entry.name.endsWith('.css')) files.push(full);
    }
    return files;
  };
  const scopedCssFiles = [
    path.join(REPO_ROOT, 'apps/web/src/v2/ui/FilterBar.css'),
    path.join(REPO_ROOT, 'apps/web/src/v2/ui/filters.css'),
    path.join(REPO_ROOT, 'apps/web/src/v2/ui/Batch.css'),
    ...walkCss(path.join(REPO_ROOT, 'apps/web/src/v2/pages')),
  ];
  for (const file of scopedCssFiles) {
    const rel = path.relative(REPO_ROOT, file);
    const content = fs.readFileSync(file, 'utf8');
    assert.equal(content.includes(':is('), false, `${rel} must not use :is() (breaks Chrome 86-87)`);
    assert.doesNotMatch(content, /:not\([^)]*,/, `${rel} must not use multi-argument :not(a, b) (breaks Chrome 86-87)`);
    if (content.includes('@container')) {
      assert.match(
        content,
        /@supports\s+not\s*\(\s*container-type:\s*inline-size\s*\)/,
        `${rel} uses @container and must include an @supports not (container-type: inline-size) media fallback`,
      );
    }
  }
  const filtersCss = fs.readFileSync(path.join(REPO_ROOT, 'apps/web/src/v2/ui/filters.css'), 'utf8');
  assert.match(filtersCss, /\.nj-filter-control\.nj-has-clear\s+\.nj-original-caret/, 'filters.css must provide plain .nj-has-clear caret rule');
  assert.equal(filtersCss.includes(':not(:has(.arco-select-open))'), false, 'filters.css must not rely on :not(:has(.arco-select-open))');
});
