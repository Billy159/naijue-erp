import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  canApproveTransfer,
  canBatchApproveTransfer,
  canUnapproveTransfer,
  ownsTransferDraft,
  type TransferPermissionPrincipal,
} from '../src/v2/pages/transfer/permissions.ts';
import { normalizeTransferQuantityInput } from '../src/v2/pages/transfer/adapters.ts';

const HALL_A = '00000000-0000-4000-8000-00000000000a';
const HALL_B = '00000000-0000-4000-8000-00000000000b';
const ACC_SP_A = '00000000-0000-4000-8000-000000000011';
const ACC_WH = '00000000-0000-4000-8000-000000000022';

const admin: TransferPermissionPrincipal = { accountId: 'acc-admin', role: 'ADMIN', roles: ['ADMIN'], hallId: null };
const warehouse: TransferPermissionPrincipal = { accountId: ACC_WH, role: 'WAREHOUSE', roles: ['WAREHOUSE'], hallId: null };
const finance: TransferPermissionPrincipal = { accountId: 'acc-fin', role: 'FINANCE', roles: ['FINANCE'], hallId: null };
const spA: TransferPermissionPrincipal = { accountId: ACC_SP_A, role: 'SALESPERSON', roles: ['SALESPERSON'], hallId: HALL_A };
const spNoHall: TransferPermissionPrincipal = { accountId: 'acc-sp-0', role: 'SALESPERSON', roles: ['SALESPERSON'], hallId: null };
const whAndSp: TransferPermissionPrincipal = { accountId: 'acc-dual-1', role: 'WAREHOUSE', roles: ['WAREHOUSE', 'SALESPERSON'], hallId: HALL_A };
const finAndSp: TransferPermissionPrincipal = { accountId: 'acc-dual-2', role: 'FINANCE', roles: ['FINANCE', 'SALESPERSON'], hallId: HALL_A };

test('canApproveTransfer allows pure salesperson ONLY when destination warehouse belongs to current hall', () => {
  // ADMIN / WAREHOUSE / dual WAREHOUSE+SALESPERSON can approve any transfer
  assert.equal(canApproveTransfer(admin, HALL_B), true);
  assert.equal(canApproveTransfer(warehouse, HALL_B), true);
  assert.equal(canApproveTransfer(whAndSp, HALL_B), true);
  assert.equal(canApproveTransfer(warehouse, null), true);

  // FINANCE cannot approve
  assert.equal(canApproveTransfer(finance, HALL_A), false);

  // Pure SALESPERSON & FINANCE+SALESPERSON: allowed ONLY for incoming to current hall
  assert.equal(canApproveTransfer(spA, HALL_A), true);
  assert.equal(canApproveTransfer(spA, HALL_B), false);
  assert.equal(canApproveTransfer(spA, null), false);
  assert.equal(canApproveTransfer(spNoHall, HALL_A), false);
  assert.equal(canApproveTransfer(finAndSp, HALL_A), true);
  assert.equal(canApproveTransfer(finAndSp, HALL_B), false);
});

test('canUnapproveTransfer and canBatchApproveTransfer stay restricted to ADMIN and WAREHOUSE', () => {
  for (const p of [admin, warehouse, whAndSp]) {
    assert.equal(canUnapproveTransfer(p), true);
    assert.equal(canBatchApproveTransfer(p), true);
  }
  for (const p of [spA, spNoHall, finAndSp, finance]) {
    assert.equal(canUnapproveTransfer(p), false);
    assert.equal(canBatchApproveTransfer(p), false);
  }
});

test('ownsTransferDraft keeps incoming warehouse/colleague drafts read-only for receiving salesperson', () => {
  const incomingFromWarehouse = {
    document: { header: { createdRole: 'WAREHOUSE', createdHallId: null, createdByAccountId: ACC_WH } },
    references: { fromHallId: HALL_B, toHallId: HALL_A },
  } as unknown as Parameters<typeof ownsTransferDraft>[0];

  const outboundOwn = {
    document: { header: { createdRole: 'SALESPERSON', createdHallId: HALL_A, createdByAccountId: ACC_SP_A } },
    references: { fromHallId: HALL_A, toHallId: HALL_B },
  } as unknown as Parameters<typeof ownsTransferDraft>[0];

  // Receiving salesperson can approve warehouse-created incoming draft, but cannot edit/void it
  assert.equal(ownsTransferDraft(incomingFromWarehouse, spA), false);
  assert.equal(canApproveTransfer(spA, incomingFromWarehouse.references.toHallId), true);

  // Outbound own draft: salesperson can edit/void it, but cannot self-approve it
  assert.equal(ownsTransferDraft(outboundOwn, spA), true);
  assert.equal(canApproveTransfer(spA, outboundOwn.references.toHallId), false);
});

test('normalizeTransferQuantityInput strips leading zeros while preserving empty and single zero', () => {
  assert.equal(normalizeTransferQuantityInput(''), '');
  assert.equal(normalizeTransferQuantityInput('   '), '');
  assert.equal(normalizeTransferQuantityInput('0'), '0');
  assert.equal(normalizeTransferQuantityInput('00'), '0');
  assert.equal(normalizeTransferQuantityInput('05'), '5');
  assert.equal(normalizeTransferQuantityInput('0012'), '12');
  assert.equal(normalizeTransferQuantityInput('15'), '15');
  assert.equal(normalizeTransferQuantityInput('abc'), 'abc');
});

test('transfer V2 audit guardrails: leading-zero strip, spec focus flow, direct-approve retry edit, focus restore, and 1280px list layout', () => {
  const dir = path.resolve(import.meta.dirname, '../src/v2/pages/transfer');
  const drawerSrc = fs.readFileSync(path.join(dir, 'TransferDetailDrawerV2.tsx'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'TransferProposalBodyV2.tsx'), 'utf8');
  const scanSrc = fs.readFileSync(path.join(dir, 'TransferScanPaneV2.tsx'), 'utf8');
  const pageSrc = fs.readFileSync(path.join(dir, 'TransferPageV2.tsx'), 'utf8');
  const listSrc = fs.readFileSync(path.join(dir, 'TransferListV2.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(dir, 'transfer.css'), 'utf8');

  assert.ok(drawerSrc.includes('normalizeTransferQuantityInput(raw)'), 'TransferDetailDrawerV2 must normalize quantity inputs');
  assert.ok(scanSrc.includes('normalizeTransferQuantityInput(val)'), 'TransferScanPaneV2 must normalize quantity inputs');
  assert.ok(drawerSrc.includes('triggerRowFocus(prow.id)') && drawerSrc.includes('setFocusReq'), 'TransferDetailDrawerV2 must advance focus from color -> fit -> first qty');
  assert.ok(drawerSrc.includes('(wasEditing || action === \'APPROVE\')') && drawerSrc.includes('autoEditVersion.current = null'), 'direct-approve failure must keep user in edit mode');
  const uiDrawerSrc = fs.readFileSync(path.resolve(dir, '../../ui/Drawer.tsx'), 'utf8');
  assert.ok(uiDrawerSrc.includes('useDrawerFocusReturn') && uiDrawerSrc.includes('target.focus({ preventScroll: true })'), 'UiDrawer must capture and restore trigger focus');
  assert.ok(listSrc.includes('tf-list-table') && listSrc.includes('tf-col-warehouse') && listSrc.includes('tf-col-items'), 'TransferListV2 must tag compact 1280px columns');
  assert.ok(cssSrc.includes('.tf-list-table') && cssSrc.includes('@media (max-width: 1380px)'), 'transfer.css must compact warehouse/items columns at 1280px');
});
