# Affiliate mint reservation reconciliation

This runbook recovers the narrow state where Involve already returned a tracked
link and the durable deeplink cache contains that exact result, but the matching
reservation is still `provider_succeeded`. It never calls Involve, retries a
mint, or alters `provider_started` rows.

## Audit first

Run the command against a Mongo URI whose path names the intended database.
Audit is the default and performs no writes:

```bash
QA_ENV=dev \
MONGO_URI='<dev Mongo URI with database path>' \
node scripts/reconcile-affiliate-mint-reservations.cjs
```

The command scans a bounded batch of 100 reservations by default (maximum 500)
and prints one JSON report. It also counts all `provider_started` rows and lists
at most the selected batch size as opaque IDs for the manual workflow below.
Output contains counts and opaque hashed record IDs only; it never prints
destinations, tracked links, credentials, owner tokens, or provider responses.

## Provision the non-production write sentinel

An apply run requires an explicit sentinel in the same database. Create it only
in the intended dev or staging database:

```javascript
db.environment_sentinels.updateOne(
  { _id: "gogocash-affiliate-mint-reconciliation-v1" },
  {
    $set: {
      purpose: "affiliate-mint-reconciliation",
      environment: "dev", // use "staging" in staging
      write_enabled: true,
      updated_at: new Date(),
    },
  },
  { upsert: true },
);
```

Remove or disable the sentinel after the maintenance window.

## Apply an exact reconciliation

Use the exact confirmation string for the selected environment:

```bash
QA_ENV=dev \
RECONCILIATION_MODE=apply \
CONFIRM_NONPROD_WRITE=affiliate-mint-reconcile-dev \
MONGO_URI='<dev Mongo URI with database path>' \
node scripts/reconcile-affiliate-mint-reservations.cjs
```

For staging, use `QA_ENV=staging` and
`CONFIRM_NONPROD_WRITE=affiliate-mint-reconcile-staging`. Production, an absent
or invalid sentinel, and a missing or incorrect confirmation are refused.

A row is changed only when all of these agree exactly:

- deterministic reservation identity, source, user, merchant, offer, and
  destination hash;
- the full canonical requested destination;
- a credential-free HTTP(S) tracked link in both the reservation and the durable
  deeplink cache;
- current reservation state `provider_succeeded`.

Apply also requires the exact unique
`affiliate_destination_identity_unique_v1` index across source, user, offer,
merchant, and destination hash. The command reads up to two cache rows for each
identity and treats more than one as ambiguous even if one row matches. A
missing or altered unique index and any cache identity mismatch refuse the
entire apply batch. The write is an atomic compare-and-set from
`provider_succeeded` to `committed`, so concurrent API replicas or command runs
are safe. A successful rerun reports zero new commits.

## `provider_started` manual evidence workflow

Do not delete, expire, reset, or automatically retry `provider_started`. Its
provider outcome is uncertain and a retry could create a duplicate external
mint.

1. Record the opaque reservation ID from the audit report and the maintenance
   window in the incident ticket.
2. Correlate server request logs, Involve provider logs, and any finance or
   conversion evidence using restricted operational access. Never paste raw
   links, credentials, or user identifiers into the ticket.
3. If provider success and the exact returned tracked link can be proven, first
   establish the matching durable deeplink cache row through an approved,
   separately reviewed repair. Then rerun this command in audit mode.
4. If the outcome cannot be proven, retain the row for financial integrity and
   escalate. Do not infer failure from missing application logs.

## Retention and anonymization scope

- `reserved`, `pre_mint_failed`, and `committed` carry an absolute 90-day
  `expires_at` and are covered by the partial TTL index. With
  `MINT_LEDGER_RETENTION_ENABLED=1`, a `committed` row whose member has an order
  on that programme is kept by that order's status, at most 2 years after it
  was made (#3109).
- `reserved` expiry is renewed only by a safe pre-provider reclaim and is
  atomically removed before `provider_started`.
- `provider_started` and `provider_succeeded` have no TTL. They remain until the
  provider outcome is resolved or exact durable-cache convergence commits the
  result.
- PDPA export uses a safe projection. It excludes internal deterministic IDs,
  identity hashes, fence or owner tokens, lease and TTL fields, and internal
  failure codes. Account-deletion language must not promise immediate removal
  of unresolved provider/financial evidence.

## Verify hosted TTL behavior

After deployment, inspect the actual dev and staging databases:

```javascript
db.affiliate_mint_reservations.getIndexes();
```

Confirm `affiliate_mint_reservation_safe_expiry_v2` has `expireAfterSeconds: 0`
and a partial filter containing exactly `reserved`, `pre_mint_failed`, and
`committed`. Sample recent records and confirm `provider_started` and
`provider_succeeded` do not carry `expires_at`. MongoDB's TTL monitor is
asynchronous, so allow for its normal scan interval before declaring an expired
test row undeleted.

Version 1 used the same key with a narrower filter and did not cover `reserved`.
The API migration creates v2 first and only then drops v1. If a hosted database
still shows v1, do not drop it until v2 exists with the exact options above. Once
v2 is confirmed, remove the obsolete index explicitly:

```javascript
db.affiliate_mint_reservations.dropIndex(
  "affiliate_mint_reservation_safe_expiry_v1",
);
```

Also confirm `db.deeplinks.getIndexes()` contains the exact unique
`affiliate_destination_identity_unique_v1` index before apply. If it is missing,
resolve duplicate identities and let the API recreate it; never bypass the
command's refusal.

## Audit poisoned auto-adoptions (#1559)

The committed-reservation command above remains nonproduction-only and does not
repair the older defect where an `auto_adopted` audit event was written while the
reservation moved to `provider_succeeded` without `tracked_deeplink`.

Use the dedicated command for that shape. Its default is a read-only audit and
production is allowed only in this read-only mode:

```bash
QA_ENV=production \
MONGO_URI='<production Mongo URI with database path>' \
npm --workspace apps/api run repair:poisoned-affiliate-adoptions
```

The single JSON report contains aggregate counts, a random audit run id, a
deterministic evidence-plan hash, an opaque target fingerprint, and 16-character
opaque record hashes only. The target fingerprint is computed from the live
replica-set name, member topology, and explicit database returned by MongoDB;
raw topology is never emitted. Missing replica-set identity, hosts, or database
name fails closed. The report never emits raw user/reservation ids, destination
URLs, tracked links, credentials, topology, or audit summaries. A repair
candidate requires all of the following:

- exactly one `affiliate.stuck_reservation.auto_adopted` audit event for the
  reservation;
- status `provider_succeeded` with `tracked_deeplink` absent;
- a structurally valid deterministic reservation identity;
- exactly one cache row matching source, user, offer, merchant, destination hash,
  and the full canonical destination URL;
- a canonical credential-free HTTP(S) link under a trusted Involve authority;
- the exact unique destination identity index.

Ambiguous, malformed, untrusted, non-exact, or unaudited rows are reported but
are never repair candidates.

### Production repair gate — do not improvise

Repair is a separate R0 operation. Audit first, attach the redacted report to the
approved incident, and provision a purpose-specific sentinel containing the
reviewed audit run id, evidence-plan hash, and target fingerprint. The hash binds
the environment, opaque Mongo target, index state, candidate set/count, exact
identities, audit-event fingerprints, and tracked-link fingerprints; a
caller-supplied run id alone is not authorization. Repair then requires all four
independent inputs:

1. `POISON_REPAIR_MODE=repair`
2. `REPAIR_AUTHORIZATION=issue-1559-approved-poison-repair`
3. `CONFIRM_REPAIR_WRITE=repair-poisoned-affiliate-adoptions-<environment>-<first-12-target-hash-characters>`
4. the reviewed `AUDIT_RUN_ID`, `APPROVED_EVIDENCE_PLAN_HASH`, and
   `APPROVED_TARGET_FINGERPRINT`, matching the sentinel's
   `approved_audit_run_id`, `approved_evidence_plan_hash`, and
   `target_fingerprint`

The sentinel id is `gogocash-affiliate-poisoned-adoption-repair-v1`, its purpose
is `affiliate-poisoned-adoption-repair`, and it must name the exact environment
and immutable `target_fingerprint` with `write_enabled: true`. Each row
operation attests the exact unique destination index immediately before opening
each transaction; `listIndexes` is never issued inside a MongoDB transaction.
Inside the transaction it rechecks the sentinel and single approved
auto-adoption event, then reads cache evidence using the approved index name as
an explicit hint and requires the exact approved tracked link before the
compare-and-set write. The repair audit, including the target fingerprint, is
inserted in the same transaction. Counters and opaque per-row receipts are added
only after commit, so MongoDB callback retries cannot overcount. If a later row
fails after earlier commits, the redacted error report lists completed outcomes
and remaining opaque ids; run a fresh audit before continuing. Remove the
sentinel after the separately approved maintenance window. Never run repair from
an unreviewed audit or by weakening a guard.
