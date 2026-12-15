import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import {
  computeMatrixMinWidth,
  formatMatrixSubtotal,
  isTransientNegativeInput,
  isValidMatrixQty,
  MAX_SIGNED_BIGINT,
  MIN_REVERSIBLE_BIGINT,
  partitionExtraColumns,
  sumMatrixRow,
} from '../src/v2/ui/size-matrix-math.ts';

test('isValidMatrixQty validates positive integers by default and signed non-zero integers when allowNegative is enabled', () => {
  // Default (allowNegative = false)
  assert.equal(isValidMatrixQty('', true), true);
  assert.equal(isValidMatrixQty('   ', true), true);
  assert.equal(isValidMatrixQty('', false), false);
  assert.equal(isValidMatrixQty('1', false), true);
  assert.equal(isValidMatrixQty(' 42 ', false), true);
  assert.equal(isValidMatrixQty(MAX_SIGNED_BIGINT.toString(), false), true);
  assert.equal(isValidMatrixQty((MAX_SIGNED_BIGINT + 1n).toString(), false), false);
  assert.equal(isValidMatrixQty('0', false), false);
  assert.equal(isValidMatrixQty('-1', false), false);
  assert.equal(isValidMatrixQty('-0', false), false);
  assert.equal(isValidMatrixQty('+1', false), false);
  assert.equal(isValidMatrixQty('01', false), false);
  assert.equal(isValidMatrixQty('1.5', false), false);
  assert.equal(isValidMatrixQty('abc', false), false);

  // Signed mode (allowNegative = true)
  assert.equal(isValidMatrixQty('', true, true), true);
  assert.equal(isValidMatrixQty('', false, true), false);
  assert.equal(isValidMatrixQty('1', false, true), true);
  assert.equal(isValidMatrixQty('-1', false, true), true);
  assert.equal(isValidMatrixQty(' -25 ', false, true), true);
  assert.equal(isValidMatrixQty(MAX_SIGNED_BIGINT.toString(), false, true), true);
  assert.equal(isValidMatrixQty(MIN_REVERSIBLE_BIGINT.toString(), false, true), true);
  // -9223372036854775808 is NOT reversible on unapprove negation and must be rejected to match backend ledger
  assert.equal(isValidMatrixQty('-9223372036854775808', false, true), false);
  assert.equal(isValidMatrixQty((MAX_SIGNED_BIGINT + 1n).toString(), false, true), false);
  assert.equal(isValidMatrixQty((MIN_REVERSIBLE_BIGINT - 1n).toString(), false, true), false);
  assert.equal(isValidMatrixQty('0', false, true), false);
  assert.equal(isValidMatrixQty('-0', false, true), false);
  assert.equal(isValidMatrixQty('-01', false, true), false);
  assert.equal(isValidMatrixQty('01', false, true), false);
  assert.equal(isValidMatrixQty('-', false, true), false);
  assert.equal(isValidMatrixQty('+1', false, true), false);
  assert.equal(isValidMatrixQty('-1.5', false, true), false);
  assert.equal(isValidMatrixQty('-abc', false, true), false);

  // Transient minus detection prevents jarring red flash while typing a negative quantity
  assert.equal(isTransientNegativeInput('-', true), true);
  assert.equal(isTransientNegativeInput(' - ', true), true);
  assert.equal(isTransientNegativeInput('-', false), false);
  assert.equal(isTransientNegativeInput('-1', true), false);
  assert.equal(isTransientNegativeInput('', true), false);
});

test('sumMatrixRow and formatMatrixSubtotal handle positive, negative, netted-zero, invalid, and overflow cases', () => {
  // Default (allowNegative = false)
  assert.equal(sumMatrixRow({ s1: '', s2: '  ' }), 0n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '', s2: '' }), { text: '', negative: false, invalid: false });
  assert.equal(sumMatrixRow({ s1: '2', s2: '3', s3: '' }), 5n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '2', s2: '3' }), { text: '5', negative: false, invalid: false });
  assert.equal(sumMatrixRow({ s1: '2', s2: '-1' }), null);
  assert.deepEqual(formatMatrixSubtotal({ s1: '2', s2: '-1' }), { text: '—', negative: false, invalid: true });
  assert.equal(sumMatrixRow({ s1: MAX_SIGNED_BIGINT.toString(), s2: '1' }), null);

  // Signed mode (allowNegative = true)
  assert.equal(sumMatrixRow({ s1: '', s2: ' ' }, true), 0n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '', s2: ' ' }, true), { text: '', negative: false, invalid: false });

  assert.equal(sumMatrixRow({ s1: '-2', s2: '-3' }, true), -5n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '-2', s2: '-3' }, true), { text: '-5', negative: true, invalid: false });

  assert.equal(sumMatrixRow({ s1: '2', s2: '-5' }, true), -3n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '2', s2: '-5' }, true), { text: '-3', negative: true, invalid: false });

  assert.equal(sumMatrixRow({ s1: '5', s2: '-2' }, true), 3n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '5', s2: '-2' }, true), { text: '3', negative: false, invalid: false });

  // Mixed exchange quantities netting to 0 should display "0" (distinct from blank row "")
  assert.equal(sumMatrixRow({ s1: '2', s2: '-2' }, true), 0n);
  assert.deepEqual(formatMatrixSubtotal({ s1: '2', s2: '-2' }, true), { text: '0', negative: false, invalid: false });

  // Invalid inputs & reversible negative overflow
  assert.equal(sumMatrixRow({ s1: '2', s2: '-' }, true), null);
  assert.deepEqual(formatMatrixSubtotal({ s1: '2', s2: '0' }, true), { text: '—', negative: false, invalid: true });
  assert.equal(sumMatrixRow({ s1: MIN_REVERSIBLE_BIGINT.toString(), s2: '-1' }, true), null);
});

test('computeMatrixMinWidth preserves 58px per size column when combined with extraColumns', () => {
  assert.equal(computeMatrixMinWidth(11), 1184);
  assert.equal(computeMatrixMinWidth(11, [{ width: 84 }, { width: 92 }]), 1360);
  assert.equal(computeMatrixMinWidth(11, [{ width: 64 }, { width: '92px' }, { width: 96 }]), 1436);
  assert.equal(computeMatrixMinWidth(2), 720);
  assert.equal(computeMatrixMinWidth(5, [{}]), 382 + 164 + 5 * 58 + 88);
});

test('partitionExtraColumns groups columns around subtotal while preserving declaration order', () => {
  assert.deepEqual(partitionExtraColumns(undefined), { beforeSubtotal: [], afterSubtotal: [] });
  assert.deepEqual(partitionExtraColumns([]), { beforeSubtotal: [], afterSubtotal: [] });

  const cols = [
    { key: 'direction', placement: 'before-subtotal' as const },
    { key: 'unitPrice' },
    { key: 'discount', placement: 'before-subtotal' as const },
    { key: 'lineAmount', placement: 'after-subtotal' as const },
  ];
  const partitioned = partitionExtraColumns(cols);
  assert.deepEqual(partitioned.beforeSubtotal.map(c => c.key), ['direction', 'discount']);
  assert.deepEqual(partitioned.afterSubtotal.map(c => c.key), ['unitPrice', 'lineAmount']);
});

test('UiSizeMatrix renders default transfer layout untouched and supports extraColumns + allowNegative + cell error bubbles', async () => {
  const temp = await mkdtemp(path.join(tmpdir(), 'naijue-sizematrix-test-'));
  try {
    const entry = path.join(temp, 'render-probe.tsx');
    const outfile = path.join(temp, 'render-probe.mjs');
    const source = `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { UiSizeMatrix } from ${JSON.stringify(path.join(process.cwd(), 'apps/web/src/v2/ui/SizeMatrix.tsx'))};

      const sizes = [
        { id: 'sz-m', name: '170/M' },
        { id: 'sz-l', name: '175/L' },
      ];

      export function renderDefaultTransfer() {
        return renderToStaticMarkup(
          <UiSizeMatrix
            editable
            sections={[{
              sizeGroupId: 'sg-1',
              sizeGroupName: '男装上衣尺码',
              sizes,
              rows: [{
                key: 'r1',
                productId: 'p1',
                productCode: '732YR5588375',
                productName: '羽绒服',
                color: '黑色',
                fit: 'A版',
                quantities: { 'sz-m': '2', 'sz-l': '-1' },
              }],
            }]}
          />,
        );
      }

      export function renderSalesWithExtraAndNegative() {
        return renderToStaticMarkup(
          <UiSizeMatrix
            editable
            allowNegative
            extraColumns={[
              {
                key: 'direction',
                title: '类型',
                width: 64,
                align: 'center',
                placement: 'before-subtotal',
                render: () => <span data-probe="dir">退换</span>,
              },
              {
                key: 'unitPrice',
                title: '单价',
                width: 92,
                align: 'right',
                placement: 'after-subtotal',
                render: (_row, ctx) => <input data-probe="price" data-has-err={ctx.error ? 'yes' : 'no'} defaultValue="" />,
                renderEntry: () => <span data-probe="entry-price">—</span>,
              },
              {
                key: 'amount',
                title: '行金额',
                width: 96,
                align: 'right',
                render: () => <span data-probe="amount">-398.00</span>,
              },
            ]}
            rowErrors={{
              r1: { extra: { unitPrice: '请填写单价' } },
            }}
            entryRow={{
              sizeGroupId: 'sg-1',
              sizes,
              productNode: <input placeholder="搜索款号" />,
            }}
            sections={[{
              sizeGroupId: 'sg-1',
              sizeGroupName: '男装上衣尺码',
              sizes,
              rows: [{
                key: 'r1',
                productId: 'p1',
                productCode: '732YR5588375',
                productName: '羽绒服',
                color: '黑色',
                fit: 'A版',
                quantities: { 'sz-m': '1', 'sz-l': '-2' },
              }],
            }]}
          />,
        );
      }

      export function renderReadOnlyNegative() {
        return renderToStaticMarkup(
          <UiSizeMatrix
            editable={false}
            allowNegative
            sections={[{
              sizeGroupId: 'sg-1',
              sizeGroupName: '男装上衣尺码',
              sizes,
              rows: [{
                key: 'r1',
                productId: 'p1',
                productCode: '732YR5588375',
                productName: '羽绒服',
                color: '黑色',
                fit: 'A版',
                quantities: { 'sz-m': '-2', 'sz-l': '' },
              }],
            }]}
          />,
        );
      }
    `;
    await symlink(path.join(process.cwd(), 'node_modules'), path.join(temp, 'node_modules'));
    await writeFile(entry, source, 'utf8');
    await build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      jsx: 'automatic',
      logLevel: 'silent',
    });

    const probe = (await import(pathToFileURL(outfile).href)) as {
      renderDefaultTransfer: () => string;
      renderSalesWithExtraAndNegative: () => string;
      renderReadOnlyNegative: () => string;
    };

    const defaultHtml = probe.renderDefaultTransfer();
    assert.ok(defaultHtml.includes('nj-matrix is-editable'), 'editable matrix adds is-editable class');
    assert.ok(defaultHtml.includes('nj-mx-sticky-right-2'), 'transfer layout keeps sticky-right-2 on subtotal');
    assert.ok(!defaultHtml.includes('nj-mx-action-divider'), 'transfer layout has no extra action divider');
    assert.ok(!defaultHtml.includes('nj-mx-extra-th'), 'transfer layout renders no extra columns');
    assert.ok(defaultHtml.includes('inputMode="numeric"'), 'default allowNegative=false uses numeric inputMode');
    assert.ok(defaultHtml.includes('nj-mx-qty-input is-invalid'), 'default allowNegative=false marks -1 invalid');
    assert.ok(defaultHtml.includes('>—</td>'), 'invalid negative quantity yields em-dash subtotal by default');

    const salesHtml = probe.renderSalesWithExtraAndNegative();
    assert.ok(salesHtml.includes('inputMode="text"'), 'allowNegative=true uses text inputMode so minus sign can be typed');
    assert.ok(salesHtml.includes('nj-mx-qty-input  is-negative') || salesHtml.includes('nj-mx-qty-input is-negative'), 'valid negative qty gets is-negative class');
    assert.ok(!salesHtml.includes('nj-mx-qty-input is-invalid'), 'valid negative qty is not marked invalid');
    assert.ok(salesHtml.includes('nj-mx-subtotal is-negative">-1</td>'), 'signed subtotal computes 1 + (-2) = -1 with negative styling');
    assert.ok(!salesHtml.includes('nj-mx-sticky-right-2'), 'subtotal drops sticky-right-2 when after-subtotal columns exist');
    assert.ok(salesHtml.includes('nj-mx-sticky-right-1 nj-mx-action-divider'), 'action column keeps sticky right-0 with left divider');
    assert.ok(salesHtml.includes('nj-mx-extra-align--center'), 'extra column supports center alignment');
    assert.ok(salesHtml.includes('nj-mx-extra-align--right'), 'extra column supports right alignment');
    assert.ok(salesHtml.includes('width:64px') && salesHtml.includes('width:92px') && salesHtml.includes('width:96px'), 'extra column widths applied to colgroup');
    assert.ok(salesHtml.includes('data-has-err="yes"'), 'cell error passed into extra column render ctx');
    assert.ok(salesHtml.includes('role="alert">请填写单价</span>'), 'extra column cell error renders red alert bubble');
    assert.ok(salesHtml.includes('data-probe="entry-price"'), 'entry row renders custom renderEntry content');
    assert.ok(
      salesHtml.includes(`min-width:${computeMatrixMinWidth(2, [{ width: 64 }, { width: 92 }, { width: 96 }])}px`),
      'matrix table applies computed min-width to prevent size column crushing',
    );

    // Verify exact header order: sizes -> before-subtotal (类型) -> 小计 -> after-subtotal (单价, 行金额) -> 操作
    const idxSizeL = salesHtml.indexOf('>175/L</th>');
    const idxDir = salesHtml.indexOf('>类型</th>');
    const idxSubtotal = salesHtml.indexOf('>小计</th>');
    const idxPrice = salesHtml.indexOf('>单价</th>');
    const idxAmount = salesHtml.indexOf('>行金额</th>');
    const idxAction = salesHtml.indexOf('>操作</th>');
    assert.ok(
      idxSizeL > 0 && idxSizeL < idxDir && idxDir < idxSubtotal && idxSubtotal < idxPrice && idxPrice < idxAmount && idxAmount < idxAction,
      'extra columns must appear in exact order around 小计',
    );

    const readOnlyHtml = probe.renderReadOnlyNegative();
    assert.ok(!readOnlyHtml.includes('nj-matrix is-editable'), 'read-only matrix omits is-editable class');
    assert.ok(readOnlyHtml.includes('nj-mx-qty-val is-negative">-2</span>'), 'read-only renders negative qty with is-negative');
    assert.ok(readOnlyHtml.includes('nj-mx-subtotal is-negative">-2</td>'), 'read-only renders negative subtotal');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
