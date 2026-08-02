# Quest incomplete-create rollback — design (not implemented)

Design review for the follow-up to issue #1299. **No code exists for this yet.**
The #1299 root-cause fix (future-start-window guard on `createQuest`) is
separate and already landed; this document covers only the residual gap it does
not close.

## The residual gap

"Save and create quest" is a client-orchestrated three-stage pipeline in
`apps/admin/src/components/quest/QuestTable.tsx` (`saveAllMutation`):

1. `POST /point/create-quest` — campaign + four banners. **Commits immediately.**
2. `PATCH /point/admin-quest/:id/tasks`
3. `PATCH /point/admin-quest/:id/rewards`

Stage 1 commits before stages 2 and 3 are attempted, and nothing rolls it back.
A campaign that fails at stage 2 or 3 is left persisted with `tasks: []` and
`rewards: []`. Because `QuestTaskCatalogService.resolveQuestCatalog` treats an
empty stored task list as a pre-migration campaign, it serves the
`legacy_offer_fallback` set instead of surfacing the failure — so the campaign
looks populated to customers while carrying none of the configured content.
That is exactly what shipped as GGQ August 2026.

The #1299 guard removes the only known trigger (creating a campaign whose
window already opened). The remaining triggers are all still reachable:

| Trigger | Source |
| --- | --- |
| `QUEST_CONFIG_REVISION_CONFLICT` | concurrent editor bumps `config_revision` between stages |
| `QUEST_TASK_V2_UNAVAILABLE` | task-v2 worker or replica-set transaction topology unavailable |
| `QUEST_TASK_STATE_INSPECTOR_UNAVAILABLE` | 503 from the inspector on a task-v2 save |
| network / browser | tab closed, connection dropped between stage 1 and stage 2 |

None of these are hypothetical, but all are transient — which is precisely why
the rollback must not be destructive-by-default.

## Why the obvious markers do not work

Both existing "not live" markers were evaluated and rejected.

**`publication_status: 'draft'`** — excluded by `activeQuestFilter`, so it hides
the campaign correctly. But `QuestRevisionService` refuses to publish anything
without `revision_of` (`quest-revision.service.ts:325`). A campaign marked draft
through this path would be **permanently unpublishable** through the admin UI.
Strictly worse than the bug it fixes.

**`status: 'close'`** — also excluded by `activeQuestFilter`, and `closeQuest`
already exists as a CAS-guarded superadmin endpoint. But there is **no reopen
path**: `updateQuestCampaign` never writes `status`, only the `isCreateRequest`
branch of `createQuest` does, and the admin UI exposes no close/reopen control
at all. Auto-closing on a transient stage-2 error would permanently kill a
campaign whose four banners had just been uploaded, recoverable only by direct
Mongo access. That is an irreversible action fired automatically on a
recoverable error — R0 under the reversibility gates.

## Proposed design — precondition-fenced delete

Delete rather than mark. An incomplete-create campaign is empty, unstarted, and
referenced by nothing, so deletion is the only option that leaves no unreachable
state behind — and retry is naturally idempotent because
`deterministicQuestId(requestKey)` maps a replayed request key back to the same
`_id`.

### Endpoint

```
POST /point/admin-quest/:id/abandon-incomplete-create
@UseGuards(AuthAdminGuard, RolesGuard)  @Roles('superadmin')
```

Body: `{ request_key: string }` — must match the quest's originating
`media_command_key`/`request_key`, so a caller can only abandon a campaign its
own session created.

### Preconditions (all required, evaluated server-side in the delete filter)

| Precondition | Reason |
| --- | --- |
| `tasks` empty or absent | a configured campaign is not an incomplete create |
| `rewards` empty or absent | same |
| `start_date > now` | never delete anything customers could have seen |
| no `task_v2_state_frozen_at` | no task-v2 state was frozen against it |
| no `legacy_payout_resolution_started_at` / `_command_key` / `legacy_payout_config_checksum` | no payout resolution touched it |
| no outbox / progress / award rows | reuse `QuestTaskStateInspector`, same signals as `QuestEconomicMutationPolicy.hasKnownEffects` |
| `revision_of` absent | revisions are the revision workflow's business, not this path |
| `campaign_revision <= 1` | it was created, not subsequently edited |

Preconditions belong in the `findOneAndDelete` filter, not in a read-then-write
check, so the delete is atomic against a concurrent edit. A non-match returns
`409` and changes nothing — never a silent success.

### Banner asset cleanup

Deleting the quest orphans up to four banner objects. `QuestMediaCleanupService`
already owns this lifecycle: journal the deleted quest's `banner_assets`
`owner_key`s via `journal()` before the delete commits, so the existing sweeper
reclaims them. **This is the part that needs the most care** — it reaches into
the durable-media subsystem (`quest-media-write.service.ts`,
`quest-media-durability.mongo.spec.ts`) and must not regress the QA-marker
cleanup path.

### Admin wiring

In `saveAllMutation`'s error path, call abandon only when *this attempt* created
the campaign and a later stage threw — i.e. `didSaveCampaignStage &&
isInitialCreate`. Do not call it when adopting a previously committed campaign
(`committedCampaignRef.current`), where retry-in-place is already the correct
and cheaper recovery.

On success, surface plainly that the campaign was rolled back and the banners
must be re-selected; do not leave the admin believing a partial campaign exists.
On abandon failure, fall back to today's message — the campaign survives and
retry-in-place still works.

## Alternatives considered

**Transactional create-complete endpoint.** One endpoint accepting campaign +
tasks + rewards, committed in a single transaction. Structurally the correct
answer and it deletes this whole problem class. Rejected for now on blast
radius: it duplicates or replaces three endpoints with independent CAS
contracts, and the money-path task/reward validation would have to be re-derived
inside it. Worth revisiting if incomplete creates recur after the #1299 guard.

**Create-as-draft, publish on completion.** Blocked by the `revision_of`
coupling in the publish path described above. Would require decoupling
publication from the revision workflow first.

## Open questions for review

1. Is deletion acceptable on the quest collection at all, or is a new
   `abandoned_at` tombstone field preferred despite the extra filter surface it
   adds to every active-quest query?
2. Should abandon be automatic on stage-2/3 failure, or an explicit admin
   action ("Discard incomplete campaign") shown alongside the error? Explicit is
   safer against transient failures and needs no heuristic about which errors
   are retryable; automatic guarantees nothing is ever left behind if the admin
   walks away.
3. Does the `campaign_revision <= 1` precondition hold for every create path,
   including the QA-marker create?

## Status

Design only. Recommend deciding question 2 before any implementation — it
determines whether this needs the error-classification logic at all.
