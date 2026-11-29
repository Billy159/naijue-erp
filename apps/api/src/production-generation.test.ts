import assert from 'node:assert/strict';
import test from 'node:test';
import { CAPACITY_VOLUMES } from './capacity-admission.ts';
import type { CapacityBytes } from './capacity-admission.ts';
import { createProductionGeneration } from './production-generation.ts';

const digest = 'a'.repeat(64);
const bytes = Object.fromEntries(CAPACITY_VOLUMES.map(volume => [volume, 1n])) as CapacityBytes;
const now = 1000;

function owner() {
  const rows = new Map<string, 'IN_FLIGHT' | 'SETTLED'>();
  const errors = { reserveBeforeSave: false, reserveAfterSave: false, read: false, settleBeforeSave: false, settleAfterSave: false };
  const calls: string[] = [];
  const { accounting } = createProductionGeneration({
    maxOwnerStateAgeMs: 10000, capacityWindowId: digest, appContainerId: digest,
  }, digest, {
    process: { pid: 1, linuxStartTicks: '1', linuxBootId: 'fixture-boot' },
    window: {
      approved: true, token: 'fixture-window', inventoryObservedAt: now, startsAt: now, expiresAt: now + 10000,
      binding: {
        candidateFingerprint: 'build', targetFingerprint: 'db', writerTopologyFingerprint: 'writer',
        inventoryFingerprint: 'volumes', processInstanceId: 'fixture-instance', restartGeneration: 1, writerCount: 1,
        physicalVolumes: Object.fromEntries(CAPACITY_VOLUMES.map(volume => [volume, 'fixture-disk'])) as
          Record<typeof CAPACITY_VOLUMES[number], string>,
      },
    },
    probeTimeoutMillis: 4000,
  }, {
    readState: async () => null,
    now: () => now,
    async request(input) {
      const { action, reservationId } = input as { action: 'reserve' | 'read' | 'settle'; reservationId: string };
      calls.push(`${action}:${reservationId}`);
      let status: string;
      if (action === 'reserve') {
        if (errors.reserveBeforeSave) throw new Error('owner disconnected before saving reserve');
        if ([...rows.values()].includes('IN_FLIGHT')) return { status: 'IN_FLIGHT_LIMIT', reservation: null, usage: null };
        rows.set(reservationId, 'IN_FLIGHT');
        if (errors.reserveAfterSave) throw new Error('owner disconnected after saving reserve');
        status = 'RESERVED';
      } else if (action === 'settle') {
        if (errors.settleBeforeSave) throw new Error('owner unavailable before saving settle');
        assert.ok(rows.has(reservationId));
        status = rows.get(reservationId) === 'SETTLED' ? 'ALREADY_SETTLED' : 'SETTLED';
        rows.set(reservationId, 'SETTLED');
        if (errors.settleAfterSave) throw new Error('owner disconnected after saving settle');
      } else {
        if (errors.read) throw new Error('owner read unavailable');
        status = rows.has(reservationId) ? 'FOUND' : 'ABSENT';
      }
      const state = rows.get(reservationId);
      const active = [...rows.values()].filter(value => value === 'IN_FLIGHT').length;
      const chargedBytes = Object.fromEntries(CAPACITY_VOLUMES.map(volume => [volume, String(rows.size)]));
      return {
        status,
        reservation: state ? { reservationId, kind: 'session', processInstanceId: 'fixture-instance', state } : null,
        usage: { admitted: { session: rows.size, upload: 0 }, active: { session: active, upload: 0 }, chargedBytes },
      };
    },
  });
  return {
    calls, errors, rows,
    reserve: (key: string) => accounting.reserve(key, 'session', now, bytes),
    complete: (key: string, known: boolean) => accounting.complete(key, 'session', known),
  };
}

test('an unacknowledged reservation is settled before the next login without replaying the original reserve', async () => {
  const fixture = owner();
  fixture.errors.reserveAfterSave = true;
  await assert.rejects(fixture.reserve('first'));
  fixture.errors.reserveAfterSave = false;
  assert.equal(fixture.rows.get('first'), 'SETTLED');
  assert.equal((await fixture.reserve('next')).status, 'RESERVED');
  assert.deepEqual(fixture.calls, ['reserve:first', 'read:first', 'settle:first', 'reserve:next']);
});

test('a temporarily unavailable owner can settle a known unused reservation on the next login', async () => {
  const fixture = owner();
  fixture.errors.reserveAfterSave = fixture.errors.read = true;
  await assert.rejects(fixture.reserve('first'));
  assert.equal(fixture.rows.get('first'), 'IN_FLIGHT');
  fixture.errors.reserveAfterSave = fixture.errors.read = false;
  assert.equal((await fixture.reserve('next')).status, 'RESERVED');
  assert.deepEqual(fixture.calls, ['reserve:first', 'read:first', 'read:first', 'settle:first', 'reserve:next']);
});

test('a reserve that never reached the ledger does not issue a settlement', async () => {
  const fixture = owner();
  fixture.errors.reserveBeforeSave = true;
  await assert.rejects(fixture.reserve('first'));
  fixture.errors.reserveBeforeSave = false;
  assert.equal((await fixture.reserve('next')).status, 'RESERVED');
  assert.deepEqual(fixture.calls, ['reserve:first', 'read:first', 'reserve:next']);
});

test('a lost settlement acknowledgement is reconciled without refunding a charge or retrying the login', async () => {
  for (const failure of ['settleBeforeSave', 'settleAfterSave'] as const) {
    const fixture = owner();
    await fixture.reserve('first');
    fixture.errors[failure] = true;
    await fixture.complete('first', true);
    fixture.errors[failure] = false;
    const next = await fixture.reserve('next');
    assert.equal(next.admitted?.session, 2);
    assert.equal(next.chargedBytes?.postgres, 2n);
    assert.equal(fixture.rows.get('first'), 'SETTLED');
    assert.equal(fixture.calls.filter(call => call === 'settle:first').length, failure === 'settleBeforeSave' ? 2 : 1);
  }
});

test('a truly uncertain database outcome remains charged and is never automatically settled', async () => {
  const fixture = owner();
  await fixture.reserve('unknown');
  await fixture.complete('unknown', false);
  assert.equal((await fixture.reserve('next')).status, 'IN_FLIGHT_LIMIT');
  assert.equal(fixture.rows.get('unknown'), 'IN_FLIGHT');
  assert.deepEqual(fixture.calls, ['reserve:unknown', 'read:unknown', 'reserve:next']);
});
