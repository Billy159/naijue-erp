import assert from 'node:assert/strict';
import test from 'node:test';
import { transferDetailResponse } from '../transfers/response-validation.ts';
import { detail as transferDetail } from '../transfers/tests/fixtures.ts';
import { salesDetailResponse } from './response-validation.ts';
import { detail as returnDetail } from './tests/fixtures.ts';

test('return lines preserve signed quantities and amounts while transfer quantities stay unsigned', () => {
  const sale = returnDetail();
  const query = { salesId: sale.document.header.id };
  const validated = salesDetailResponse(sale, query);
  assert.equal(validated.document.lines[0]?.quantity, '-1');
  assert.equal(validated.document.header.netDue, '-900719925474099301');
  const invalidHeader = { ...sale.document.header, updatedAt: '2026-02-30T00:00:00Z' };
  assert.throws(() => salesDetailResponse({ ...sale, document: { ...sale.document, header: invalidHeader } }, query),
    { name: 'TypeError', message: 'Invalid sales read response.' });

  const transfer = transferDetail();
  const transferQuery = { transferId: transfer.document.header.id };
  assert.equal(transferDetailResponse(transfer, transferQuery).document.lines[0]?.quantity, '9007199254740993');
  const lines = transfer.document.lines.map(line => ({ ...line, quantity: '-1' }));
  assert.throws(() => transferDetailResponse({ ...transfer, document: { ...transfer.document, lines } }, transferQuery),
    { name: 'TypeError', message: 'Invalid native transfer response.' });
});
