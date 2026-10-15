# Next preview provisioning step

Prepared on 2026-10-15. This is a reviewable proposal; no resources or
credentials have been created by this packet.

## Publish the routing guard

Publish the current `codex/preview-test-readiness` diff as a focused PR. The
S5 CLI must reject another host, physical database or branch before opening a
connection. Hyperdrive verification must require the exact branch-qualified
application user. Both checks pin the approved preview target independently
of a caller-supplied fingerprint.

Stage only the reviewed S5 guard/test and preview-readiness documentation
paths. Run normal Git hooks. Merge by squash only after `CI / CI gate` and
`DevSecOps / Release readiness · DevSecOps` succeed on the exact PR head and
all other applicable checks settle successfully. Publication changes no
database permissions, Worker bindings or routing ownership.

## Create empty private storage

Target the existing GoGoCash Cloudflare account, verified before execution.
Create two Standard R2 buckets with an APAC location hint:

| Proposed bucket | Purpose and isolation |
| --- | --- |
| `gogocash-preview-private-evidence` | Original preview recovery backup and private evidence. Existing data has unproven provenance; no laptop copy and no bootstrap-reader access. |
| `gogocash-preview-mongo-archives` | Canonical producer archives after the source is proven synthetic. The later bootstrap reader is limited to this bucket. |

From a clean temporary directory, use the installed Wrangler executable with
the verified account explicitly pinned and `--env-file /dev/null`:

```sh
preview_wrangler=/Users/kunanonjarat/.codex/worktrees/w1-s5-readiness/gogocash-monorepo-main/node_modules/.bin/wrangler
export CLOUDFLARE_ACCOUNT_ID=187ab61ed9dbc6e616cb23e6b95aa8f1
"$preview_wrangler" r2 bucket create gogocash-preview-private-evidence --location apac --storage-class Standard --env-file /dev/null
"$preview_wrangler" r2 bucket create gogocash-preview-mongo-archives --location apac --storage-class Standard --env-file /dev/null
```

Keep the same explicit account environment and absolute executable for inventory,
info, development-URL and domain checks. Do not rely on Wrangler's cached account.

Recheck the inventory before each create. Stop on a name collision or uncertain
outcome; never adopt or overwrite an existing resource by assumption. Do not
enable `r2.dev`, attach a domain, add CORS, configure lifecycle deletion, create
keys, upload data or change any existing bucket in this step. The APAC hint
does not establish a particular country or legal residency guarantee.

Verify each bucket with `r2 bucket info --json`, `r2 bucket dev-url get` and
`r2 bucket domain list`, under the same pinned account. Success means both
names exist, Standard storage is reported, public development access is
disabled and no custom domain is attached. Keep only sanitized metadata.
If a post-create check fails, stop before any upload; deleting a created
bucket requires separate authority. Empty buckets are independently removable
after owner review, and application traffic is unaffected by their creation.

R2 Standard currently costs $0.015/GB-month, $4.50/million Class A operations
and $0.36/million Class B operations; the account-level free allowance and
rounding apply. Empty storage adds no GB-month usage, while creation and
verification make a few operations. Future archive volume is unmeasured;
this packet authorizes neither uploads nor a recurring backup schedule.
See [Cloudflare pricing](https://developers.cloudflare.com/r2/pricing/).

## Remaining activation inputs

All eight `PREVIEW_BOOTSTRAP_*` Depot secret names were absent at inspection.
Keep their existing [workflow secret contract](README.md#secrets-and-execution):
repository scope, branch `main`, workflow `preview-bootstrap.yml`. Do not add an
environment selector unless the workflow is changed to declare that environment.

The provider-default owner, `etl_loader` and `verify_ro` are the existing
approved principal model. Obtain their existing credentials through a secure
custody path; absence from Depot does not authorize resetting passwords.
The metadata-reader Keychain item is not a bootstrap credential. No secret
value belongs in this document, a PR, a command argument or a tool result.

Later execution still needs the private-network producer/restore proof,
synthetic replacement authority, exact source/archive provenance, actual
principal capabilities, recovery acknowledgement and founder-merged matching
authorization records. Creating empty buckets or merging the guard supplies
none of those receipts. Follow [testing readiness](TEST-READINESS.md) and the
[activation packet](ACTIVATION.md) in order.
