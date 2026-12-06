import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SelectionBudgetError,
  areAllMatchedSelected,
  deselectAllMatchedItems,
  orderPinnedFilterItems,
  sanitizeFilterSearch,
  selectAllMatchedItems,
  toggleAllMatchedItems,
  toggleFilterItem,
} from './filter-selection.ts';

const W1 = { id: 'w-1', label: '丁桥店XM仓库' };
const W2 = { id: 'w-2', label: '世贸银泰ST仓库' };
const W3 = { id: 'w-3', label: '东阳好乐多仓库' };
const W4 = { id: 'w-4', label: '义乌银泰ST仓库' };
const W_DISABLED = { id: 'w-5', label: '已停用仓库', disabled: true };

test('toggleFilterItem selects only clicked item from All (null) and returns null when last item is unchecked', () => {
  const step1 = toggleFilterItem(null, W4);
  assert.deepEqual(step1, [W4]);

  const step2 = toggleFilterItem(step1, W2);
  assert.deepEqual(step2, [W4, W2]);

  const step3 = toggleFilterItem(step2, W4);
  assert.deepEqual(step3, [W2]);

  const step4 = toggleFilterItem(step3, W2);
  assert.equal(step4, null);
});

test('toggleFilterItem ignores disabled choices and enforces maxSelections budget', () => {
  assert.equal(toggleFilterItem(null, W_DISABLED), null);
  assert.deepEqual(toggleFilterItem([W1], W_DISABLED), [W1]);
  assert.throws(() => toggleFilterItem([W1, W2], W3, 2), SelectionBudgetError);
});

test('toggleAllMatchedItems selects all enabled matches merged with existing selection, and toggles them off when already selected', () => {
  const matched = [W2, W4, W_DISABLED];
  assert.equal(areAllMatchedSelected(null, matched), false);

  const selected = toggleAllMatchedItems([W1], matched, 10);
  assert.deepEqual(selected, [W1, W2, W4]);
  assert.equal(areAllMatchedSelected(selected, matched), true);

  const deselected = toggleAllMatchedItems(selected, matched, 10);
  assert.deepEqual(deselected, [W1]);
  assert.equal(areAllMatchedSelected(deselected, matched), false);

  const backToAll = toggleAllMatchedItems([W2, W4], matched, 10);
  assert.equal(backToAll, null);
});

test('toggleAllMatchedItems enforces maxSelections budget without mutating current selection', () => {
  assert.throws(() => toggleAllMatchedItems([W1], [W2, W3, W4], 3), SelectionBudgetError);
});

test('orderPinnedFilterItems floats snapshotted pinned selections to top including off-page selections', () => {
  const page1 = [W1, W2, W3];
  const selected = [W2, W4];
  const pinned = new Set(['w-2', 'w-4']);

  const ordered = orderPinnedFilterItems(page1, selected, pinned);
  assert.deepEqual(
    ordered.map(x => x.id),
    ['w-2', 'w-4', 'w-1', 'w-3'],
  );

  // Adding W3 mid-session without changing pinned snapshot keeps row order stable.
  const stableOrder = orderPinnedFilterItems(page1, [W2, W4, W3], pinned);
  assert.deepEqual(
    stableOrder.map(x => x.id),
    ['w-2', 'w-4', 'w-1', 'w-3'],
  );
});

test('selectAllMatchedItems strictly adds without clearing existing matches, and deselectAllMatchedItems strictly removes', () => {
  const matched = [W2, W4, W_DISABLED];
  const alreadyAll = selectAllMatchedItems([W1, W2, W4], matched, 10);
  assert.deepEqual(alreadyAll, [W1, W2, W4]);
  assert.deepEqual(deselectAllMatchedItems([W1, W2, W4], matched), [W1]);
  assert.equal(deselectAllMatchedItems([W2, W4], matched), null);
});

test('sanitizeFilterSearch strips control chars and truncates to maxLength', () => {
  assert.equal(sanitizeFilterSearch('银泰\u0000\n\tST', 10), '银泰ST');
  assert.equal(sanitizeFilterSearch('1234567890', 5), '12345');
});
