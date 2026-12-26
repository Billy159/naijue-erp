import assert from 'node:assert/strict';
import { decimalToMinor, quantity, multiplyMoney } from '../packages/domain/src/values.ts';
import { createSalesService } from '../packages/application/src/sales-service.ts';
import { LatestQuery } from '../apps/web/src/loading/latest-query.ts';
assert.equal(multiplyMoney(decimalToMinor('0.10', { scale: 2 }), quantity('3')), 30n);
assert.equal(typeof createSalesService, 'function');
assert.equal(typeof LatestQuery, 'function');
console.log('Native TS module resolution and exact arithmetic smoke check pass. No server started; no database/client constructed.');
