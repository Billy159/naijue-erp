import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { CapacityAdmissionRejected } from './capacity-admission.ts';
import { createLocalDiskCapacityAdmission } from './local-disk-capacity.ts';

test('local disk capacity admits, enforces concurrency and rejects after close', async () => {
  const admission = createLocalDiskCapacityAdmission({
    paths: [tmpdir()],
    minimumFreeBytes: 1n,
    maxConcurrent: 2,
    cacheTtlMillis: 1000,
  });
  const a = await admission.acquire('session');
  const b = await admission.acquire('upload');
  a.assertValid();
  await assert.rejects(() => admission.acquire('session'), err => err instanceof CapacityAdmissionRejected && err.reason === 'IN_FLIGHT_LIMIT');
  a.release();
  assert.throws(() => a.assertValid(), err => err instanceof CapacityAdmissionRejected && err.reason === 'LEASE_RELEASED');
  const c = await admission.acquire('session');
  c.release();
  b.release();
  admission.close();
  await assert.rejects(() => admission.acquire('session'), err => err instanceof CapacityAdmissionRejected && err.reason === 'CLOSED');
});

test('local disk capacity rejects LOW_WATER when minimumFreeBytes exceeds free space', async () => {
  const admission = createLocalDiskCapacityAdmission({
    paths: [tmpdir()],
    minimumFreeBytes: 1n << 62n,
    maxConcurrent: 4,
    cacheTtlMillis: 0,
  });
  await assert.rejects(() => admission.acquire('session'), err => err instanceof CapacityAdmissionRejected && err.reason === 'LOW_WATER');
  admission.close();
});
