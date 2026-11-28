# Whole-package publication readiness: 32 exact policies

Independent candidate following the in-flight 12-table fix. The same STABLE, no-argument standard_business_ready() remains authoritative. Each USING rule wraps only that result in an uncorrelated scalar SELECT. PostgreSQL can evaluate it once per policy reference in the plan rather than for every row. It is not an application cache, a role bypass, or a value reused across statements.

Scope: the exact 32 existing Runtime27 policy tables; no RLS disabled, changes to role grants, added indexes, changed guard body, or data updates. All WITH CHECK expressions remain exactly original, as do staged batch clauses, row-parent visibility, scoped app predicates and the existing administrator bootstrap exception. Writes' WITH CHECK and import/operation gates stay unchanged. Per-document batch state and per-warehouse/SKU evidence are not global invariants and must not be removed.

Both the Runtime27 application and Fresh35 ordinary startup policy comparator recognize only the complete old (0), document-only (12), or unified (32) cohort. All remaining exact catalogue checks, source/target binding, table policy metadata and privileges stay in force. Mixed and rogue rules fail closed. Historical install/import and STANDARD_V1 profiles retain the original contracts.

## Main controller integration

1. Rebase on the controller's actual code. Use either the fe2e0b2 patch or the stacked document-code patch, not both. Rebuild and re-seal the source set, launch adapter, expected schema identity and rollback receipts. Execute the real full startup and versioned installs in an independent database before any formal cutover; source proof for the policy section alone does not satisfy a full release.
2. Have T45 use the original controlled maintenance workflow. Run psql -X -f readback.sql to verify the exact previous shape. Preserve original configuration and data. psql -X -f apply.sql transitions all 32 in one transaction (20 actual changes from the 12-table cohort). Locks are NOWAIT; any error rolls the transaction back. Independently read back all 32.
3. Rollback to the known previous shape using rollback-to-document.sql or rollback-to-old.sql, then read back. Do not change the application query budget here; five-second rollout is independent.
4. Verify original authentication, staged invisibility, warehouse/store access, actual approve/undo, history, exact counts and quantities, and browser results in the final same-image candidate.

The new PostgreSQL verification exercises the two actual policy comparison fragments, the original guard and index, and synthetic source rows with a runtime role. It does not stand in for the entire signed launcher or formal app permissions. Direct per-warehouse/SKU proofs are separately preserved and accelerated in maintained inventory / single-product candidates. This patch does not change those private proof functions or pretend they are identical for all keys.
