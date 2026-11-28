# v0.0.1 business SQL budget: 2s → 5s

This is a separate release input, not a DB change or an automatic production launch. The version-ten runtime template and the slow-query release's already-bound template use `postgres.statementTimeoutMillis=2000` and `postgres.queryTimeoutMillis=2500`. The existing `BoundedPostgresPool` sends the first to PostgreSQL and requires a strictly longer client query deadline. The reviewed candidate pair is **5000 ms server, 5500 ms client**, retaining 500 ms of client margin. This covers business statements using the shared application pool; separate migration, import, maintenance, acquisition, lock, idle-transaction, gateway and frontend limits are unchanged. It does not change access, roles, connection pool size, or SQL. An individual page can run several statements, so its total duration is not capped by 5 seconds.

Controller integration: use the final approved generation's actual base template, hash, build identity and source inputs. Transform it *before* binding the runtime template hash, bootstrap members and release identity. Do not patch live files or re-use a previously bound deployment signature. The exact template must still be checked and re-sealed through the original pipeline. This change is independent from the inventory indexing, the two-document policy patch, and four release-workflow tasks; T45 alone changes the official site. Do not wait for the inventory projection to deploy this separately if the controller elects to publish it.

```sh
# On a private operator workspace, not the live template.
python3 prepare.py apply --input APPROVED.json --approved-input-sha256 EXPECTED_SHA256 --output CANDIDATE.json
python3 -B -m unittest -v test_prepare
```

Prefer restoring the previous sealed template to roll back. The CLI also supports `rollback` against the exact candidate digest for a new signed release. It rejects unexpected or half-changed settings and never overwrites an existing file. It does not print target details or secrets.

Publish gates: read back `SHOW statement_timeout` from the actual application connection (must be `5s`) and the paired driver deadline from the running bound artifact; verify old lock/acquisition settings, authorization separation, and baseline results. Measure the agency's usual and wide concurrent read paths after switching. Record 500/57014 and pool-acquisition failures as well as successful latency. Do not invent a new performance target from the timeout or disable original slow-query fixes.
