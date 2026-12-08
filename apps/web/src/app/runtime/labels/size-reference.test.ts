import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupExcelStandardSize } from './size-reference.ts';

test('lookupExcelStandardSize maps men top A/B/C/D fits accurately', () => {
  assert.deepEqual(lookupExcelStandardSize('男装上衣尺码', 'A版', 'ALL', '175/L'), { offlineModel: '175/92A', offlineSpec: '50' });
  assert.deepEqual(lookupExcelStandardSize('男装上衣尺码', 'B版', 'ALL', '175/L'), { offlineModel: '175/96B', offlineSpec: '50' });
  assert.deepEqual(lookupExcelStandardSize('男装上衣尺码', 'C版', 'ALL', '175/L'), { offlineModel: '175/100C', offlineSpec: '50' });
  assert.deepEqual(lookupExcelStandardSize('男装上衣尺码', 'D版', 'ALL', '175/L'), { offlineModel: '175/104D', offlineSpec: '50' });
  assert.equal(lookupExcelStandardSize('男装上衣尺码', 'A版', 'ALL', '无尺码'), null);
});

test('lookupExcelStandardSize maps men pants numeric and women top/bottom scopes', () => {
  assert.deepEqual(lookupExcelStandardSize('男装裤子尺码', 'A版', 'ALL', '30'), { offlineModel: '170/76A', offlineSpec: '30' });
  assert.equal(lookupExcelStandardSize('男装裤子尺码', 'A版', 'TOP', '30'), null);
  assert.deepEqual(lookupExcelStandardSize('男装裤子尺码', 'A版', 'ALL', '38'), { offlineModel: '185/104C', offlineSpec: '38' });
  assert.equal(lookupExcelStandardSize('男装裤子尺码', 'A版', 'BOTTOM', '44'), null);
  assert.equal(lookupExcelStandardSize('男装裤子尺码', 'A版', 'ALL', '44'), null);
  assert.equal(lookupExcelStandardSize('女装尺码组', 'A版', 'ALL', '160/M'), null);
  assert.deepEqual(lookupExcelStandardSize('女装尺码组', 'A版', 'TOP', '160/M'), { offlineModel: '160/84A', offlineSpec: 'M' });
  assert.deepEqual(lookupExcelStandardSize('女装尺码组', 'B版', 'TOP', '160/M'), { offlineModel: '160/86B', offlineSpec: 'M' });
  assert.deepEqual(lookupExcelStandardSize('女装尺码组', 'A版', 'BOTTOM', '160/M'), { offlineModel: '160/68A', offlineSpec: 'M' });
  assert.deepEqual(lookupExcelStandardSize('女装尺码组', 'C版', 'BOTTOM', '160/M'), { offlineModel: '160/72C', offlineSpec: 'M' });
  assert.equal(lookupExcelStandardSize('鞋码', 'A版', 'ALL', '44'), null);
  assert.equal(lookupExcelStandardSize('鞋码', 'A版', 'BOTTOM', '40'), null);
  assert.equal(lookupExcelStandardSize('童装尺码', 'A版', 'ALL', '160/XS'), null);
  assert.equal(lookupExcelStandardSize('女童装尺码', 'A版', 'TOP', '160/XS'), null);
  assert.equal(lookupExcelStandardSize('女装尺码组', 'D版', 'TOP', '160/M'), null);
  assert.equal(lookupExcelStandardSize('男装裤子尺码', 'D版', 'BOTTOM', '175/L'), null);
  assert.equal(lookupExcelStandardSize('女装裤子尺码', 'A版', 'TOP', '160/M'), null);
  assert.equal(lookupExcelStandardSize('箱包尺码', 'A版', 'BOTTOM', '30'), null);
  assert.equal(lookupExcelStandardSize('男装上衣尺码', 'A版', 'ALL', '175/46'), null);
  assert.equal(lookupExcelStandardSize('男装上衣尺码', 'A版', 'ALL', '170/175/L'), null);
  assert.equal(lookupExcelStandardSize('男装上衣尺码', 'A版', 'ALL', '210/XL'), null);
  assert.equal(lookupExcelStandardSize('女包尺码', 'A版', 'TOP', 'M'), null);
  assert.equal(lookupExcelStandardSize('通用帽子尺码', 'A版', 'ALL', 'M'), null);
  assert.equal(lookupExcelStandardSize('男装帽子尺码', 'A版', 'ALL', 'M'), null);
  assert.equal(lookupExcelStandardSize('女装帽子尺码', 'A版', 'TOP', 'M'), null);
  assert.equal(lookupExcelStandardSize('女装尺码组', 'A版', 'TOP', '160/XS'), null);
  assert.equal(lookupExcelStandardSize('男装上衣尺码', 'A版', 'BOTTOM', '175/L'), null);
  assert.equal(lookupExcelStandardSize('男装上装', 'A版', 'BOTTOM', '175/L'), null);
  assert.equal(lookupExcelStandardSize('女装上衣尺码', 'A版', 'BOTTOM', '160/M'), null);
  assert.equal(lookupExcelStandardSize('男装下装', 'A版', 'TOP', '175/L'), null);
  assert.equal(lookupExcelStandardSize('男装尺码', 'A版', 'ALL', '175/L'), null);
  assert.deepEqual(lookupExcelStandardSize('男装尺码', 'A版', 'TOP', '175/L'), { offlineModel: '175/92A', offlineSpec: '50' });
  assert.deepEqual(lookupExcelStandardSize('男装尺码', 'A版', 'BOTTOM', '175/L'), { offlineModel: '175/82A', offlineSpec: '48' });
});
