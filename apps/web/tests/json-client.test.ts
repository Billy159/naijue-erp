import assert from 'node:assert/strict';
import test from 'node:test';
import { createFinanceHttpClient, FinanceHttpError, isDefiniteFinanceWriteFailure, todayIso } from '../src/finance/client.ts';
import { createSalesPerformanceHttpClient, SalesPerformanceHttpError } from '../src/sales-performance/client.ts';
import { createPayrollHttpClient } from '../src/payroll/client.ts';
import { createPurchaseHttpClient } from '../src/purchases/http-client.ts';
import { createDispatchReferenceHttpClient } from '../src/dispatch/api.ts';
import { createJsonClient } from '../src/transport/json-client.ts';
import type { HttpQueryOptions } from '../src/transport/http-query.ts';

const http = (fetch: HttpQueryOptions['fetch']) => ({ origin: 'https://example.test/', basePath: '/erp/api/', fetch });
const finance = (fetch: HttpQueryOptions['fetch']) => createFinanceHttpClient(http(fetch)).readReferences;
const performance = (fetch: HttpQueryOptions['fetch']) => createSalesPerformanceHttpClient(http(fetch)).getWecomSettings;

test('JSON requests keep deployment paths, credentials, headers and cancellation signals', async () => {
  const signal = new AbortController().signal;
  const calls: RequestInit[] = [];
  const client = createJsonClient(http(async (url, init) => {
    assert.equal(url, 'https://example.test/erp/api/items');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.signal, signal);
    assert.equal(new Headers(init.headers).get('accept'), 'application/json');
    calls.push(init);
    return Response.json({ ok: true });
  }), { ErrorType: SalesPerformanceHttpError, messages: {}, malformedMessage: 'invalid' });
  assert.deepEqual(await client.get('/items', signal), { ok: true });
  await client.post('/items', { page: 2 }, signal);
  assert.deepEqual(calls.map(c => [c.method, c.body, new Headers(c.headers).get('content-type')]), [
    ['GET', undefined, null], ['POST', '{"page":2}', 'application/json'],
  ]);
  assert.throws(() => createFinanceHttpClient({ ...http(fetch), basePath: 'https://other.test' }), TypeError);
});

test('finance and performance preserve distinct status mappings and fallback messages', async () => {
  for (const [status, kind, message] of [
    [401, 'unauthenticated', '登录已失效，请重新登录'],
    [403, 'forbidden', '当前账号无权访问此财务功能'],
    [404, 'not-found', '操作失败，请稍后重试'],
    [409, 'conflict', '数据状态已发生变化，请刷新后再试'],
    [400, 'invalid', '操作失败，请稍后重试'],
    [422, 'invalid', '操作失败，请稍后重试'],
    [500, 'server', '操作失败，请稍后重试'],
  ] as const) {
    const reply = async () => new Response('invalid JSON', { status });
    await assert.rejects(finance(reply)(), err => {
      assert.ok(err instanceof FinanceHttpError);
      assert.equal(isDefiniteFinanceWriteFailure(err), status !== 500);
      assert.deepEqual([err.kind, err.status, err.code, err.message], [kind, status, `HTTP_${status}`, message]);
      return true;
    });
    await assert.rejects(performance(reply)(), {
      name: 'SalesPerformanceHttpError', status, code: `HTTP_${status}`,
      kind: status === 404 || status === 409 ? 'server' : kind,
      message: status === 403 ? '当前账号无权访问业绩报告' : status === 409 ? '操作失败，请稍后重试' : message,
    });
  }
  await assert.rejects(finance(async () => Response.json({
    error: { code: 'IDEMPOTENCY_CONFLICT', message: '请核实原单' },
  }, { status: 409 }))(), err => {
    assert.ok(err instanceof FinanceHttpError);
    assert.equal(err.message, '请核实原单');
    assert.equal(isDefiniteFinanceWriteFailure(err), false);
    return true;
  });
});

for (const [read, ErrorType, message] of [
  [finance, FinanceHttpError, '服务端响应中断或不完整，请重试确认操作结果'],
  [performance, SalesPerformanceHttpError, '服务端响应不完整，请重试'],
] as const) {
  test(`${ErrorType.name} distinguishes invalid success, network failures and cancellation`, async () => {
    for (const body of ['null', '{']) {
      await assert.rejects(read(async () => new Response(body))(), {
        name: ErrorType.name, kind: 'network', code: 'MALFORMED_RESPONSE', status: 200, message,
      });
    }
    const offline = read(async () => { throw new TypeError(); });
    await assert.rejects(offline(), { code: 'NETWORK_ERROR', message: '网络连接中断，请检查网络后重试' });
    const cancelled = { name: 'AbortError', kind: 'aborted', code: 'ABORTED', message: '请求已取消' };
    await assert.rejects(offline(AbortSignal.abort()), cancelled);
    await assert.rejects(read(async () => { throw new DOMException('', 'AbortError'); })(), cancelled);
    await assert.rejects(read(async () => new Response(new ReadableStream({
      start(controller) { controller.error(new DOMException('', 'AbortError')); },
    })))(), cancelled);
  });
}

test('finance business date rolls over at Shanghai midnight', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T16:00:00Z') });
  assert.equal(todayIso(), '2026-12-25');
});

test('web clients keep raw English failures out of user messages', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  const failed = async () => Response.json({ error: { message: 'Internal Server Error' } }, { status: 500 });
  const chinese = (error: unknown) => error instanceof Error && /[一-鿿]/.test(error.message)
    && !/Failed to fetch|Internal Server Error/.test(error.message);
  for (const send of [offline, failed]) {
    await assert.rejects(createPayrollHttpClient(send).post('sheet'), chinese);
    await assert.rejects(createPayrollHttpClient(send).download('full'), chinese);
    await assert.rejects(createDispatchReferenceHttpClient(http(send)).getMeta(), chinese);
    await assert.rejects(createPurchaseHttpClient({ ...http(send), origin: 'https://example.test' }).readReceipt('key', new AbortController().signal), chinese);
    await assert.rejects(performance(send)(), chinese);
  }
});
