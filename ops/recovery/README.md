# Rehearse rollback, paired recovery and monitoring

Run the check on **sanitized, independently collected reports**. This module
contains no actual runtime, PG, route or alert sender command:

    python3 -B -m ops.recovery.review decide observations.json
    python3 -B -m ops.recovery.review program observed-program-rehearsal.json
    python3 -B -m ops.recovery.review recovery observed-recovery-rehearsal.json
    python3 -B -m ops.recovery.review alert observed-monitor-sample.json

The input shapes are illustrated in `test_recovery_review.py`. The verified
operator must confirm provenance; a caller-authored JSON alone is not a
qualified receipt. Missing fields are errors, not successful defaults.
`PRESERVE_AND_REVIEW_WRITES` forbids replacing new data with an old backup;
`ISOLATED_RESTORE_ONLY` is not authorization to switch the live route.

## T45's remaining acceptance

1. Rehearse a deliberately non-ready *isolated* candidate. Under the existing
   lock, retire only its own generation, select the previous known-readable
   artifact, reconnect the same rehearsal DB/media and prove authorized query
   and known recent writes. Record first authorized query rather than health
   only. Establish the tested compatibility contract for the live DB.
2. Use the existing managed backup/restore system. Bind actual current
   production cluster, data/WAL/ media/config pair and key availability.
   Restore to a new restricted recovery workspace, not daily testing or
   the source volume, with no published port. Verify replay point, roles,
   representative authorized document totals and media hashes. Record
   incident time, last recoverable point and first usable query. 15 minutes
   is a target, not a guarantee; same-host storage is not off-site recovery.
3. Hook alerts to the previously approved actual channel, not a new receiver.
   Persist the last state under the monitor's existing ownership. Exercise
   stale point, missing WAL or storage warnings in isolation. Record actual
   delivery receipt for both alert and resolution. The local return value
   only says what should be sent; it is not proof that anyone received it.

Do not include names, credentials, session cookies, source payloads, restored
DB bytes or private configuration in this handoff.
