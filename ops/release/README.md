# Online candidate prestage (local implementation)

This module works in a dedicated candidate root without opening a DB, applying
credentials, operating the running app, or switching a route. It is **not**
the installed receiver, signature checker, production owner or policy manager.

## Contract

- Trusted integration supplies an immutable `Binding`: build ID, archive size,
  and SHA-256 of the archive, manifest and deployment index. Bytes and the
  hash assertions must arrive from independently trusted sources. The local CLI
  calculates its own pins for rehearsal only.
- `begin(operation, binding)` returns the canonical operation. Reuse that
  operation in subsequent calls, even if a second caller proposed another.
  Same operation/different pin and same build/different pin fail closed.
- `append(operation, offset, bytes, prefixSha256)` accepts at most 1 MiB.
  An acknowledgement has a fsynced prefix and durable offset. After a lost ACK,
  recover that offset using `status`, or replay exactly a previously confirmed
  range with its original prefix. An unacknowledged suffix is discarded before
  the next append. The dedicated root must have an external hard disk budget;
  the module bounds one compressed payload (128 MiB), expanded bytes (512 MiB),
  member count (16,000) and each metadata file (4 MiB).
- `finalize(operation, manifest, index)` pins the metadata and exact archive.
  `ARCHIVE_VERIFIED` does not mean the files are ready. `prepare(operation)`
  extracts regular catalogued files only, checks lengths and digests, reads them
  all back, and atomically publishes the payload under the candidate root. This
  gives `MATERIALIZED`, explicitly **not activatable**. Failed validation must
  not produce a ready receipt.
- `prepare(operation, authority)` can publish `CANDIDATE_READY` only after a
  privileged **external** adapter independently checks that the operation's
  temporary scope is withdrawn. It binds the receipt to the canonical
  operation, artefact/manifest/index pins and directory's device/inode.
  Never instantiate `Withdrawn` from an HTTP request or arbitrary response.
  The adapter must verify the trusted original readback and be idempotent
  if the withdrawal acknowledgement was lost. Do not re-enter this store
  from the callback: the operation lock remains held. No adapter is shipped
  into the local CLI.

## T45 integration and later acceptance (not exercised here)

| Existing owner | Integration boundary |
| --- | --- |
| Issuer and `register_cas.py`, current `require_combined_reception_basis` | Define independent online-candidate action and signed pins. Match local candidate ID, owner, directory, window and resources; maintain existing CAS and policy protections. Do not weaken the existing stopped-only action. |
| `a21rc1.py::AppArtifactContinuation.admit` and the receiver | Adapt the bounded online identity to begin/status/append/finalize; enforce operation ID and root ownership before dispatch; use current resume evidence. Do not give this identity service, route, old DB or policy writes. |
| Existing narrow policy and original-result readers | Use the authorized management identity to revoke only the active scope; check original policy state using the independent reader before returning `Withdrawn`. Retrying after unknown completion must inspect the original operation, not allocate rights again. |
| Existing materializer and production owner | Match `CANDIDATE_READY` against original policy evidence, package identity, validated runtime/deployment index, directory identity and owner. Independently prove this before allowing existing locked stop/start. No production activation in this change. |

The owner must provision a dedicated private single-writer filesystem scope
with no hostile concurrent writers (the module uses an advisory lock, not a
security sandbox). Physical scope, signed authorization/expiration, independent
withdrawal and activation checks, quota across jobs and eventual cleanup of
abandoned scratch directories belong to the managed integration. Never sweep
unknown directories or reuse a different deployment index silently.

## Local rehearsal

```sh
python3 -B -m unittest discover -s tests/release-handoff -p test_online_prestage.py -v
mkdir -m 700 "$CANDIDATE_ROOT" # new, empty directory; use its real absolute path
python3 -B -m ops.release.candidate init-local --root "$CANDIDATE_ROOT"
python3 -B -m ops.release.candidate prepare --root "$CANDIDATE_ROOT" --operation local-1 \
  --archive "$ARCHIVE" --manifest "$RELEASE_MANIFEST" --index "$DEPLOYMENT_INDEX"
python3 -B -m ops.release.candidate status --root "$CANDIDATE_ROOT" --operation local-1
```

The CLI is deliberately unable to claim ready or perform activation. The
loopback test server uses a synthetic row and synthetic auth context. The real
release archive can additionally be staged offline without running its code.
Neither result constitutes formal service/production simultaneous acceptance.

## Signed cutover window

The protected T45 START can call `ops.release.observer_public_carrier.render`
with its existing signed phase, control, and registrar. The phase binds the
reviewed worker bytes and both observed timer definitions. Use the signed
release-workflow public operation key. This step follows independent
receipt and withdrawal verification.

The worker waits for existing monitor runs, then arms and checks independent
systemd restoration before deferring T16 and T48. The original START still
checks other ERP jobs, backup, database, request identity and timing. Use
`close_command` with the same plan and signed implementation pin for early
`restore`, then `verify-recovered` to confirm a fresh successful run for each
timer. The independent timeout covers caller loss. Reception never opens a
cutover window.
