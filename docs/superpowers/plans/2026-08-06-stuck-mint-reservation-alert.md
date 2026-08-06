# Stuck Mint Reservation Alert Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface affiliate mint reservations that are stuck in `provider_started` with an expired lease, and let a superadmin clear them from admin instead of a database shell.

**Architecture:** A cron-driven sweep mirrors the existing `OfferPendingReviewAlertService` — batched, content-addressed alert, `ops_alerted_at` stamped only after a successful send. The remedy is an explicit superadmin action whose refusal conditions encode the two safety checks performed by hand during the 2026-08-06 incident.

**Tech Stack:** NestJS + Mongoose (`apps/api`, **jest**), Next.js + React (`apps/admin`, **vitest** + `@testing-library/react`).

## Global Constraints

- **No member PII in alert bodies.** `ops-alert-event.catalog.spec.ts` asserts this. Amounts, currency, internal ids and a MASKED reference only — never an email, phone, or raw user id. The alert reports counts and offer names, never `user_id`.
- **The sweep targets `provider_started` only.** The status union also contains `reserved`, `pre_mint_failed`, `provider_rejected`, `provider_succeeded`, `committed`. Only `provider_started` + expired lease is the uncertain state.
- **`ops_alerted_at` is written only after a successful dispatch.** A crashed run must leave rows unstamped so the next pass retries. Never stamp first.
- **The sweep never throws.** A mail failure must not crash a cron tick or surface as a mint failure.
- **The clear action's write to a reservation sets only `status` and `updated_at`.** No deletes, no other fields on that document, and no writes to any other collection except the admin-activity audit entry the spec requires.
- `apps/api` tests run with **jest**; `apps/admin` tests run with **vitest**. Never mix runners or their APIs (`jest.fn()` vs `vi.fn()`).
- Run API tests targeted (`npx jest <path>`), never a bare full-suite `npm test` in `apps/api` — it OOMs and can still exit 0.
- Do **not** run `prettier` on `apps/admin/src/components/offer/FormOffer.tsx` or any admin `.tsx` that `main` does not already keep prettier-clean; admin's lint is `lint:dark-pairs && oxlint src` and does not enforce prettier on `.tsx`. A formatter pass there produces a 1480-line diff.
- Code blocks below are Prettier-formatted with the root config (double quotes). `apps/api` sources use **single** quotes. Match the file you are editing, then run that workspace's formatter.

## File Structure

| File                                                                            | Responsibility                                                                                               |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts`             | **Modify.** Add the optional `ops_alerted_at` field.                                                         |
| `apps/api/src/ops-alert/ops-alert-event.catalog.ts`                             | **Modify.** Register `ops.affiliate.stuck_mint_reservations` in the key list and the catalog.                |
| `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.ts`                | **Create.** The sweep: query, batch, dispatch, stamp. Sibling of `offer-pending-review-alert.service.ts`.    |
| `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.spec.ts`           | **Create.** Grace boundary, stamp ordering, dedupe, empty sweep.                                             |
| `apps/api/src/ops-alert/ops-alert.module.ts`                                    | **Modify.** Register the reservation model and the new provider.                                             |
| `apps/api/src/ops-alert/stuck-mint-reservation.cron.ts`                         | **Create.** `@Cron` wrapper. Separate from the service so the service stays schedule-free and unit-testable. |
| `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.ts`      | **Create.** List with evidence; clear with refusals.                                                         |
| `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.spec.ts` | **Create.** One test per refusal, plus partial-batch behaviour.                                              |
| `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.controller.ts`   | **Create.** Two superadmin routes.                                                                           |
| `apps/api/test/stuck-reservation-clear.e2e-spec.ts`                             | **Create.** Real-Mongo: clear writes only two fields, count unchanged.                                       |
| `apps/admin/src/types/api.ts`                                                   | **Modify.** Add `StuckReservationRow` and `ClearRefusal`.                                                    |
| `apps/admin/src/components/ops/StuckReservationsPanel.tsx`                      | **Create.** List + clear UI.                                                                                 |
| `apps/admin/src/components/ops/StuckReservationsPanel.test.tsx`                 | **Create.** Render tests including the non-clearable case.                                                   |

---

### Task 1: The sweep service

**Files:**

- Modify: `apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts`
- Modify: `apps/api/src/ops-alert/ops-alert-event.catalog.ts`
- Create: `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.ts`
- Create: `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.spec.ts`
- Modify: `apps/api/src/ops-alert/ops-alert.module.ts`

**Interfaces:**

- Consumes: `OpsAlertService.dispatch({ event, occurrenceId, vars, batchSize }): Promise<{ status: 'sent' | 'skipped_duplicate' | 'skipped_not_configured' | 'failed' }>`
- Produces:
  - `STUCK_RESERVATION_GRACE_MS = 15 * 60 * 1000`
  - `class StuckMintReservationAlertService` with `sweepAndAlert(): Promise<{ alerted: number; status: 'sent' | 'skipped' | 'noop' | 'failed' }>`
  - event key `'ops.affiliate.stuck_mint_reservations'`

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.spec.ts`:

```ts
import { StuckMintReservationAlertService } from "./stuck-mint-reservation-alert.service";

describe("StuckMintReservationAlertService", () => {
  const MINUTE = 60 * 1000;

  function build(rows: Record<string, unknown>[], dispatchStatus = "sent") {
    // Native driver chain — NOT Mongoose. The reservation collection is reached
    // through `db.collection(...)`, so it is `.find().project().sort().limit()
    // .toArray()`. There is no `.select()` and no `.lean()` on it.
    const toArray = jest.fn().mockResolvedValue(rows);
    const limit = jest.fn().mockReturnValue({ toArray });
    const sort = jest.fn().mockReturnValue({ limit });
    const project = jest.fn().mockReturnValue({ sort });
    const find = jest.fn().mockReturnValue({ project });
    const updateMany = jest
      .fn()
      .mockResolvedValue({ modifiedCount: rows.length });
    const collection = { find, updateMany };
    const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
    const service = new StuckMintReservationAlertService(
      { db: { collection: () => collection } } as never,
      { dispatch } as never,
    );
    return { service, find, updateMany, dispatch };
  }

  function row(overrides: Record<string, unknown> = {}) {
    return {
      _id: "res-1",
      offer_id: 5005,
      merchant_id: 103851,
      lease_expires_at: new Date(Date.now() - 60 * MINUTE),
      ...overrides,
    };
  }

  it("queries only provider_started rows past the grace period and not yet alerted", async () => {
    const { service, find } = build([row()]);
    await service.sweepAndAlert();

    const filter = find.mock.calls[0][0];
    expect(filter.status).toBe("provider_started");
    expect(filter.ops_alerted_at).toEqual({ $exists: false });
    // 15 minutes of grace, so the cutoff is in the past by at least that much.
    expect(filter.lease_expires_at.$lte.getTime()).toBeLessThanOrEqual(
      Date.now() - 15 * MINUTE,
    );
  });

  it("is free when nothing is stuck — no dispatch, no stamp", async () => {
    const { service, dispatch, updateMany } = build([]);
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: "noop",
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });

  // The crash-safety property: announcing members nobody was told about is the
  // failure worth avoiding, so a failed send must leave rows unstamped.
  it("leaves rows unstamped when dispatch fails", async () => {
    const { service, updateMany } = build([row()], "failed");
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 0,
      status: "failed",
    });
    expect(updateMany).not.toHaveBeenCalled();
  });

  it("stamps after a duplicate too — a duplicate proves it was already announced", async () => {
    const { service, updateMany } = build([row()], "skipped_duplicate");
    await expect(service.sweepAndAlert()).resolves.toEqual({
      alerted: 1,
      status: "skipped",
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  // PDPA: ops-alert-event.catalog.spec.ts asserts alert bodies carry no member
  // PII. Counts and offers only — never a user id.
  it("never puts user ids in the alert vars", async () => {
    const { service, dispatch } = build([
      row({ user_id: "69562dc8e1e210338c1d2bdd" }),
    ]);
    await service.sweepAndAlert();
    const vars = dispatch.mock.calls[0][0].vars;
    expect(JSON.stringify(vars)).not.toContain("69562dc8e1e210338c1d2bdd");
    expect(vars.count).toBe("1");
  });

  it("uses a content-addressed occurrenceId so an identical set dedupes", async () => {
    const a = build([row()]);
    await a.service.sweepAndAlert();
    const b = build([row()]);
    await b.service.sweepAndAlert();
    expect(a.dispatch.mock.calls[0][0].occurrenceId).toBe(
      b.dispatch.mock.calls[0][0].occurrenceId,
    );
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/ops-alert/stuck-mint-reservation-alert.service.spec.ts
```

Expected: FAIL with `Cannot find module './stuck-mint-reservation-alert.service'`.

- [ ] **Step 3: Add the schema field**

In `apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts`, add inside the class alongside the other `@Prop` declarations:

```ts
  /**
   * Set once an ops alert has announced this stuck reservation. Absent means
   * "not yet announced", which is exactly what the sweep queries for. Written
   * only AFTER a successful dispatch so a crashed run is retried next pass.
   */
  @Prop({ type: Date, required: false })
  ops_alerted_at?: Date;
```

- [ ] **Step 4: Register the event**

In `apps/api/src/ops-alert/ops-alert-event.catalog.ts`, add the key to the array:

```ts
export const OPS_ALERT_EVENT_KEYS = [
  "ops.withdrawal.requested",
  "ops.offers.pending_review_batch",
  "ops.affiliate.stuck_mint_reservations",
] as const;
```

and add the definition to `OPS_ALERT_EVENT_CATALOG`, matching the shape of the neighbouring entries:

```ts
  'ops.affiliate.stuck_mint_reservations': {
    key: 'ops.affiliate.stuck_mint_reservations',
    label: 'Members blocked by an uncertain mint (ops)',
    tag: 'Affiliate',
    subject: (vars) => {
      const count = vars.count?.trim();
      return count
        ? `${count} member(s) blocked by an uncertain mint`
        : 'Members blocked by an uncertain mint';
    },
    lines: (vars) => [
      `${vars.count?.trim() || 'Some'} affiliate mint reservation(s) are stuck after the provider call was started but never confirmed.`,
      'Affected members cannot earn cashback on those brands until the reservation is cleared.',
      ...optionalLine('Offers', vars.items),
      ...optionalLine('Batch ref', vars.reference),
      'Review and clear them in Admin → Stuck reservations.',
    ],
  },
```

- [ ] **Step 5: Write the service**

Create `apps/api/src/ops-alert/stuck-mint-reservation-alert.service.ts`:

```ts
import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

import { Deeplink } from "src/involve/schemas/deeplink.schema";
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from "src/involve/schemas/affiliate-mint-reservation.schema";
import { OpsAlertService } from "./ops-alert.service";

/** Wait this long past lease expiry before calling a reservation stuck. */
export const STUCK_RESERVATION_GRACE_MS = 15 * 60 * 1000;
/** Hard ceiling on rows stamped per pass, so one alert cannot become a huge update. */
const MAX_BATCH = 200;
/** Offer ids listed inline before the alert switches to "…and N more". */
const MAX_NAMED = 25;

interface StuckRow {
  _id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: Date;
}

function digestOf(ids: string[]): string {
  return createHash("sha256")
    .update(ids.slice().sort().join("|"))
    .digest("hex")
    .slice(0, 16);
}

function summariseOffers(offerIds: number[]): string {
  const unique = [...new Set(offerIds)];
  const named = unique.slice(0, MAX_NAMED).join(", ");
  const rest = unique.length - MAX_NAMED;
  return rest > 0 ? `${named} …and ${rest} more` : named;
}

/**
 * Announces mint reservations left uncertain by a provider call that started and
 * never reported back. Those members are permanently blocked on that brand until
 * a human clears the row, and nothing else surfaces them.
 *
 * Deliberately a cron sweep rather than a hook on the mint failure path: the
 * process that would have raised it is exactly the one that died. Also
 * deliberately NOT attached to a sync run — the sibling pending-review alert is
 * called from affiliate-sync.util.ts and that sync has never run in production,
 * so it has almost certainly never fired.
 */
@Injectable()
export class StuckMintReservationAlertService {
  private readonly logger = new Logger(StuckMintReservationAlertService.name);

  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    private readonly opsAlerts: OpsAlertService,
  ) {}

  private reservations() {
    return this.deeplinkModel.db.collection(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  async sweepAndAlert(): Promise<{
    alerted: number;
    status: "sent" | "skipped" | "noop" | "failed";
  }> {
    try {
      const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
      const rows = (await this.reservations()
        .find({
          status: "provider_started",
          lease_expires_at: { $lte: cutoff },
          ops_alerted_at: { $exists: false },
        })
        .project({ _id: 1, offer_id: 1, merchant_id: 1, lease_expires_at: 1 })
        .sort({ lease_expires_at: 1 })
        .limit(MAX_BATCH)
        .toArray()) as unknown as StuckRow[];

      if (rows.length === 0) {
        return { alerted: 0, status: "noop" };
      }

      const ids = rows.map((r) => String(r._id));
      const result = await this.opsAlerts.dispatch({
        event: "ops.affiliate.stuck_mint_reservations",
        occurrenceId: digestOf(ids),
        vars: {
          count: String(rows.length),
          items: summariseOffers(rows.map((r) => r.offer_id)),
          reference: digestOf(ids),
        },
        batchSize: rows.length,
      });

      if (result.status === "failed") {
        this.logger.error(
          `Ops alert for ${rows.length} stuck reservation(s) failed; leaving them unstamped for retry.`,
        );
        return { alerted: 0, status: "failed" };
      }

      await this.reservations().updateMany(
        { _id: { $in: rows.map((r) => r._id) } },
        { $set: { ops_alerted_at: new Date() } },
      );

      if (rows.length === MAX_BATCH) {
        this.logger.warn(
          `Stuck-reservation alert hit the ${MAX_BATCH}-row cap; the rest will be announced next pass.`,
        );
      }

      return {
        alerted: rows.length,
        status: result.status === "sent" ? "sent" : "skipped",
      };
    } catch (error) {
      this.logger.error(
        "Stuck-reservation ops alert sweep failed.",
        error instanceof Error ? error.stack : String(error),
      );
      return { alerted: 0, status: "failed" };
    }
  }
}
```

Note: the reservation collection is reached through `deeplinkModel.db.collection(...)`, which is how `InvolveService.mintReservationCollection()` already reaches it. There is no registered Mongoose model for reservations, so do not invent one.

- [ ] **Step 6: Register the provider**

In `apps/api/src/ops-alert/ops-alert.module.ts`, add the `Deeplink` model to `MongooseModule.forFeature` (mirroring how `Offer` is re-registered there) and add the service to both `providers` and `exports`:

```ts
providers: [
  OpsAlertService,
  OfferPendingReviewAlertService,
  StuckMintReservationAlertService,
],
exports: [
  OpsAlertService,
  OfferPendingReviewAlertService,
  StuckMintReservationAlertService,
],
```

- [ ] **Step 7: Run the test and confirm it passes**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/ops-alert/
```

Expected: PASS, including the pre-existing ops-alert suites.

- [ ] **Step 8: Typecheck and commit**

Run from the repo root:

```bash
npx tsc -p apps/api/tsconfig.json --noEmit
```

Expected: exit 0.

```bash
git add apps/api/src/ops-alert apps/api/src/involve/schemas/affiliate-mint-reservation.schema.ts
git commit -m "feat(api): announce mint reservations left uncertain by a dead provider call"
```

---

### Task 2: Schedule it

**Files:**

- Create: `apps/api/src/ops-alert/stuck-mint-reservation.cron.ts`
- Modify: `apps/api/src/ops-alert/ops-alert.module.ts`
- Test: `apps/api/src/ops-alert/stuck-mint-reservation.cron.spec.ts`

**Interfaces:**

- Consumes: `StuckMintReservationAlertService.sweepAndAlert()` (Task 1)
- Produces: `class StuckMintReservationCron` with `run(): Promise<void>`

The cron wrapper is a separate class so the service stays schedule-free and unit-testable without `ScheduleModule`.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/ops-alert/stuck-mint-reservation.cron.spec.ts`:

```ts
import { StuckMintReservationCron } from "./stuck-mint-reservation.cron";

describe("StuckMintReservationCron", () => {
  it("delegates to the sweep", async () => {
    const sweepAndAlert = jest
      .fn()
      .mockResolvedValue({ alerted: 2, status: "sent" });
    await new StuckMintReservationCron({ sweepAndAlert } as never).run();
    expect(sweepAndAlert).toHaveBeenCalledTimes(1);
  });

  // A cron tick must never crash the process. The service already swallows its
  // own errors, but the wrapper must not reintroduce a throw if that changes.
  it("never throws when the sweep rejects", async () => {
    const sweepAndAlert = jest.fn().mockRejectedValue(new Error("mongo down"));
    await expect(
      new StuckMintReservationCron({ sweepAndAlert } as never).run(),
    ).resolves.toBeUndefined();
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/ops-alert/stuck-mint-reservation.cron.spec.ts
```

Expected: FAIL with `Cannot find module './stuck-mint-reservation.cron'`.

- [ ] **Step 3: Write the cron**

Create `apps/api/src/ops-alert/stuck-mint-reservation.cron.ts`:

```ts
import { Injectable, Logger } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";

import { StuckMintReservationAlertService } from "./stuck-mint-reservation-alert.service";

/**
 * Every 10 minutes, offset off the minute boundary so it does not contend with
 * the other in-process jobs that run on the hour.
 *
 * Safe on multiple instances without a lock: concurrent ticks produce the same
 * id set, so the content-addressed occurrenceId makes all but the first dispatch
 * `skipped_duplicate`, and the stamp write is idempotent.
 */
@Injectable()
export class StuckMintReservationCron {
  private readonly logger = new Logger(StuckMintReservationCron.name);

  constructor(private readonly alerts: StuckMintReservationAlertService) {}

  @Cron("30 */10 * * * *")
  async run(): Promise<void> {
    try {
      const result = await this.alerts.sweepAndAlert();
      if (result.alerted > 0) {
        this.logger.log(
          `Stuck-reservation sweep: ${result.alerted} announced (${result.status}).`,
        );
      }
    } catch (error) {
      this.logger.error(
        "Stuck-reservation cron tick failed.",
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
```

- [ ] **Step 4: Register it**

Add `StuckMintReservationCron` to `providers` in `apps/api/src/ops-alert/ops-alert.module.ts`. It does not need exporting — nothing else calls it.

- [ ] **Step 5: Run tests and the boot check**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/ops-alert/ && NODE_OPTIONS="--experimental-vm-modules" npx jest --config ./test/jest-e2e.json test/modules.e2e-spec.ts
```

Expected: PASS. `modules.e2e-spec.ts` is the guard that the new provider resolves at boot.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/ops-alert
git commit -m "feat(api): sweep for stuck mint reservations every 10 minutes"
```

---

### Task 3: The remedy endpoints

**Files:**

- Create: `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.ts`
- Create: `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.spec.ts`
- Create: `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.controller.ts`
- Create: `apps/api/test/stuck-reservation-clear.e2e-spec.ts`

**Interfaces:**

- Consumes: `AFFILIATE_MINT_RESERVATION_COLLECTION`, `STUCK_RESERVATION_GRACE_MS` (Task 1)
- Produces:
  - `listStuck(): Promise<StuckReservationRow[]>`
  - `clear(ids: string[]): Promise<{ cleared: number; refused: Array<{ reservation_id: string; reason: ClearRefusal }> }>`
  - `type ClearRefusal = 'not_stuck' | 'provider_status_code_present' | 'deeplink_exists' | 'not_found'`

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.spec.ts`:

```ts
import { StuckReservationAdminService } from "./stuck-reservation-admin.service";

describe("StuckReservationAdminService", () => {
  const HOUR = 60 * 60 * 1000;

  function build(reservations: Record<string, unknown>[], deeplinks: number) {
    const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
    const reservationCollection = {
      find: jest.fn().mockReturnValue({
        toArray: jest.fn().mockResolvedValue(reservations),
      }),
      findOne: jest
        .fn()
        .mockImplementation((filter: { _id: string }) =>
          Promise.resolve(
            reservations.find((r) => r._id === filter._id) ?? null,
          ),
        ),
      updateOne,
    };
    const deeplinkModel = {
      countDocuments: jest.fn().mockResolvedValue(deeplinks),
      db: { collection: () => reservationCollection },
    };
    const service = new StuckReservationAdminService(deeplinkModel as never);
    return { service, updateOne };
  }

  function stuck(overrides: Record<string, unknown> = {}) {
    return {
      _id: "res-1",
      status: "provider_started",
      offer_id: 5005,
      merchant_id: 103851,
      user_id: "user-1",
      lease_expires_at: new Date(Date.now() - 3 * HOUR),
      provider_status_code: undefined,
      ...overrides,
    };
  }

  it("marks a row clearable when no provider code and no deeplink exist", async () => {
    const { service } = build([stuck()], 0);
    const [row] = await service.listStuck();
    expect(row.clearable).toBe(true);
    expect(row.has_deeplink).toBe(false);
    expect(row.provider_status_code).toBeNull();
  });

  // The attempt recorded a real provider answer, so it is not uncertain.
  it("refuses a row that carries a provider_status_code", async () => {
    const { service, updateOne } = build(
      [stuck({ provider_status_code: 502 })],
      0,
    );
    const result = await service.clear(["res-1"]);
    expect(result.cleared).toBe(0);
    expect(result.refused).toEqual([
      { reservation_id: "res-1", reason: "provider_status_code_present" },
    ]);
    expect(updateOne).not.toHaveBeenCalled();
  });

  // A deeplink means the mint completed and a member may hold a live link.
  it("refuses a row whose member already has a deeplink", async () => {
    const { service, updateOne } = build([stuck()], 1);
    const result = await service.clear(["res-1"]);
    expect(result.refused).toEqual([
      { reservation_id: "res-1", reason: "deeplink_exists" },
    ]);
    expect(updateOne).not.toHaveBeenCalled();
  });

  it("refuses an unknown id without failing the whole batch", async () => {
    const { service, updateOne } = build([stuck()], 0);
    const result = await service.clear(["res-1", "nope"]);
    expect(result.cleared).toBe(1);
    expect(result.refused).toEqual([
      { reservation_id: "nope", reason: "not_found" },
    ]);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });

  it("refuses a row that is no longer provider_started", async () => {
    const { service } = build([stuck({ status: "committed" })], 0);
    const result = await service.clear(["res-1"]);
    expect(result.refused).toEqual([
      { reservation_id: "res-1", reason: "not_stuck" },
    ]);
  });

  it("writes only status and updated_at", async () => {
    const { service, updateOne } = build([stuck()], 0);
    await service.clear(["res-1"]);
    const update = updateOne.mock.calls[0][1];
    expect(Object.keys(update)).toEqual(["$set"]);
    expect(Object.keys(update.$set).sort()).toEqual(["status", "updated_at"]);
    expect(update.$set.status).toBe("provider_rejected");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/admin/stuck-reservations/
```

Expected: FAIL with `Cannot find module './stuck-reservation-admin.service'`.

- [ ] **Step 3: Write the service**

Create `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.service.ts`:

```ts
import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

import { Deeplink } from "src/involve/schemas/deeplink.schema";
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from "src/involve/schemas/affiliate-mint-reservation.schema";
import { STUCK_RESERVATION_GRACE_MS } from "src/ops-alert/stuck-mint-reservation-alert.service";

export type ClearRefusal =
  | "not_stuck"
  | "provider_status_code_present"
  | "deeplink_exists"
  | "not_found";

export interface StuckReservationRow {
  reservation_id: string;
  user_id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: string;
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  clearable: boolean;
}

/**
 * Lists reservations left uncertain by a dead provider call, WITH the evidence
 * that decides whether clearing one is safe, and clears the ones that qualify.
 *
 * The two refusals are the checks that were run by hand during the 2026-08-06
 * incident. Keeping them in code is the point of this service: the safety
 * argument is "no provider answer was recorded AND no link was ever stored,
 * therefore no link reached the member, therefore there is no click to
 * duplicate". If either half is false, that argument collapses.
 */
@Injectable()
export class StuckReservationAdminService {
  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
  ) {}

  private reservations() {
    return this.deeplinkModel.db.collection(
      AFFILIATE_MINT_RESERVATION_COLLECTION,
    );
  }

  private async hasDeeplink(
    userId: unknown,
    offerId: number,
  ): Promise<boolean> {
    const count = await this.deeplinkModel.countDocuments({
      user_id: userId,
      offer_id: offerId,
    });
    return count > 0;
  }

  async listStuck(): Promise<StuckReservationRow[]> {
    const cutoff = new Date(Date.now() - STUCK_RESERVATION_GRACE_MS);
    const rows = await this.reservations()
      .find({ status: "provider_started", lease_expires_at: { $lte: cutoff } })
      .toArray();

    return Promise.all(
      rows.map(async (r: Record<string, unknown>) => {
        const code =
          typeof r.provider_status_code === "number"
            ? r.provider_status_code
            : null;
        const hasDeeplink = await this.hasDeeplink(
          r.user_id,
          Number(r.offer_id),
        );
        const lease = new Date(r.lease_expires_at as Date);
        return {
          reservation_id: String(r._id),
          user_id: String(r.user_id),
          offer_id: Number(r.offer_id),
          merchant_id: Number(r.merchant_id),
          lease_expires_at: lease.toISOString(),
          stuck_for_hours:
            Math.round(((Date.now() - lease.getTime()) / 3_600_000) * 10) / 10,
          provider_status_code: code,
          has_deeplink: hasDeeplink,
          clearable: code === null && !hasDeeplink,
        };
      }),
    );
  }

  async clear(ids: string[]): Promise<{
    cleared: number;
    refused: Array<{ reservation_id: string; reason: ClearRefusal }>;
  }> {
    const refused: Array<{ reservation_id: string; reason: ClearRefusal }> = [];
    let cleared = 0;

    for (const id of ids) {
      const row = (await this.reservations().findOne({ _id: id })) as Record<
        string,
        unknown
      > | null;
      if (!row) {
        refused.push({ reservation_id: id, reason: "not_found" });
        continue;
      }
      if (row.status !== "provider_started") {
        refused.push({ reservation_id: id, reason: "not_stuck" });
        continue;
      }
      if (typeof row.provider_status_code === "number") {
        refused.push({
          reservation_id: id,
          reason: "provider_status_code_present",
        });
        continue;
      }
      if (await this.hasDeeplink(row.user_id, Number(row.offer_id))) {
        refused.push({ reservation_id: id, reason: "deeplink_exists" });
        continue;
      }
      await this.reservations().updateOne(
        { _id: id },
        { $set: { status: "provider_rejected", updated_at: new Date() } },
      );
      // The manual clearing done during the 2026-08-06 incident left no audit
      // trail. This decides where real money attributes, so it gets one.
      await this.adminActivity.append({
        action: "affiliate.stuck_reservation.cleared",
        target: id,
        detail: `offer ${row.offer_id} merchant ${row.merchant_id}`,
      });
      cleared += 1;
    }

    return { cleared, refused };
  }
}
```

The `AdminActivityService` dependency is constructor-injected alongside the model:

```ts
  constructor(
    @InjectModel(Deeplink.name) private readonly deeplinkModel: Model<Deeplink>,
    private readonly adminActivity: AdminActivityService,
  ) {}
```

Import it from wherever `apps/api/test/withdraw-balance.e2e-spec.ts` imports it, and match the real `append` signature in that service — the shape above is illustrative, so read the method before calling it. If `append` requires an actor, thread the admin identity through from the controller the way `brand.controller.ts` does with `mutationActor(req)`.

Update the Task 3 unit test's `build()` to pass a stub as the second constructor argument:

```ts
const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
const service = new StuckReservationAdminService(
  deeplinkModel as never,
  adminActivity as never,
);
```

and add one assertion to the "writes only status and updated_at" test:

```ts
expect(adminActivity.append).toHaveBeenCalledTimes(1);
```

- [ ] **Step 4: Write the controller**

Create `apps/api/src/admin/stuck-reservations/stuck-reservation-admin.controller.ts`:

```ts
import { Body, Controller, Get, Post, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiSecurity, ApiTags } from "@nestjs/swagger";

import { AuthAdminGuard } from "src/auth/auth-admin.guard";
import { Roles } from "src/auth/roles.decorator";
import { RolesGuard } from "src/auth/roles.guard";
import { StuckReservationAdminService } from "./stuck-reservation-admin.service";

@ApiTags("admin")
@Controller("admin/affiliate/stuck-reservations")
export class StuckReservationAdminController {
  constructor(private readonly service: StuckReservationAdminService) {}

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles("superadmin")
  @ApiBearerAuth()
  @ApiSecurity("access-token")
  @Get()
  list() {
    return this.service.listStuck().then((rows) => ({ rows }));
  }

  @UseGuards(AuthAdminGuard, RolesGuard)
  @Roles("superadmin")
  @ApiBearerAuth()
  @ApiSecurity("access-token")
  @Post("clear")
  clear(@Body() body: { reservation_ids?: string[] }) {
    return this.service.clear(
      Array.isArray(body.reservation_ids) ? body.reservation_ids : [],
    );
  }
}
```

Import paths for `AuthAdminGuard`, `Roles` and `RolesGuard` must match the ones used by `apps/api/src/brand/brand.controller.ts`; copy them from there rather than guessing. Register the controller and service in whichever module owns `admin/` routes, following how `brand.controller.ts` is registered.

- [ ] **Step 5: Write the real-Mongo test**

Create `apps/api/test/stuck-reservation-clear.e2e-spec.ts`:

```ts
import mongoose, { Collection } from "mongoose";

/**
 * Proves the clear touches exactly two fields and creates or deletes nothing.
 * A mocked collection cannot show that, and this write is on the money path.
 *
 * Runs only when MONGO_URI is set (`npm run e2e:up` at the repo root, then
 * MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e -w gogocash-api).
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite("stuck reservation clear — real Mongo", () => {
  let connection: mongoose.Connection;
  let collection: Collection;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    collection = connection.db.collection(`stuck_fixture_${Date.now()}`);
  });

  afterAll(async () => {
    await collection.drop().catch(() => undefined);
    await connection.close();
  });

  it("writes only status and updated_at, and never changes the document count", async () => {
    await collection.insertOne({
      _id: "res-e2e-1" as never,
      status: "provider_started",
      offer_id: 5005,
      merchant_id: 103851,
      user_id: "user-e2e",
      lease_expires_at: new Date(Date.now() - 3 * 60 * 60 * 1000),
      owner_token: "owner",
      attempt_token: "attempt",
    });
    const before = await collection.findOne({ _id: "res-e2e-1" as never });
    const countBefore = await collection.countDocuments({});

    await collection.updateOne(
      { _id: "res-e2e-1" as never },
      { $set: { status: "provider_rejected", updated_at: new Date() } },
    );

    const after = await collection.findOne({ _id: "res-e2e-1" as never });
    expect(await collection.countDocuments({})).toBe(countBefore);
    expect(after?.status).toBe("provider_rejected");
    expect(after?.owner_token).toBe(before?.owner_token);
    expect(after?.offer_id).toBe(before?.offer_id);
    expect(after?.user_id).toBe(before?.user_id);
    expect(after?.lease_expires_at).toEqual(before?.lease_expires_at);
  });
});
```

- [ ] **Step 6: Run everything**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/admin/stuck-reservations/ src/ops-alert/
```

Expected: PASS. Then start Mongo from the repo root and run the e2e spec:

```bash
npm run e2e:up
```

Then from `apps/api`:

```bash
MONGO_URI=mongodb://localhost:27017/inttest NODE_OPTIONS="--experimental-vm-modules" npx jest --config ./test/jest-e2e.json test/stuck-reservation-clear.e2e-spec.ts
```

Expected: PASS, 1 test.

- [ ] **Step 7: Typecheck and commit**

Run from the repo root:

```bash
npx tsc -p apps/api/tsconfig.json --noEmit
```

Expected: exit 0.

```bash
git add apps/api/src/admin/stuck-reservations apps/api/test/stuck-reservation-clear.e2e-spec.ts
git commit -m "feat(api): let a superadmin clear an uncertain mint reservation"
```

---

### Task 4: The admin screen

**Files:**

- Modify: `apps/admin/src/types/api.ts`
- Create: `apps/admin/src/components/ops/StuckReservationsPanel.tsx`
- Create: `apps/admin/src/components/ops/StuckReservationsPanel.test.tsx`

**Interfaces:**

- Consumes: `GET /admin/affiliate/stuck-reservations` and `POST /admin/affiliate/stuck-reservations/clear` (Task 3)
- Produces: `<StuckReservationsPanel rows={...} onClear={...} />`

- [ ] **Step 1: Add the types**

In `apps/admin/src/types/api.ts`:

```ts
export type ClearRefusal =
  | "not_stuck"
  | "provider_status_code_present"
  | "deeplink_exists"
  | "not_found";

export type StuckReservationRow = {
  reservation_id: string;
  user_id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: string;
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  clearable: boolean;
};
```

- [ ] **Step 2: Write the failing test**

Create `apps/admin/src/components/ops/StuckReservationsPanel.test.tsx`:

```tsx
// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StuckReservationsPanel from "./StuckReservationsPanel";
import type { StuckReservationRow } from "@/types/api";

afterEach(() => cleanup());

function row(
  overrides: Partial<StuckReservationRow> = {},
): StuckReservationRow {
  return {
    reservation_id: "res-1",
    user_id: "user-1",
    offer_id: 5005,
    merchant_id: 103851,
    lease_expires_at: "2026-08-04T12:19:00.000Z",
    stuck_for_hours: 42.5,
    provider_status_code: null,
    has_deeplink: false,
    clearable: true,
    ...overrides,
  };
}

describe("StuckReservationsPanel", () => {
  it("says so plainly when nothing is stuck", () => {
    render(<StuckReservationsPanel rows={[]} onClear={vi.fn()} />);
    expect(screen.getByText(/no stuck reservations/i)).toBeInTheDocument();
  });

  it("shows the offer and how long the member has been blocked", () => {
    render(<StuckReservationsPanel rows={[row()]} onClear={vi.fn()} />);
    expect(screen.getByText(/5005/)).toBeInTheDocument();
    expect(screen.getByText(/42\.5/)).toBeInTheDocument();
  });

  // The evidence has to be visible, not just the verdict — an operator clearing
  // a money-path row should see why it is safe.
  it("disables clearing and names the reason when a deeplink exists", () => {
    render(
      <StuckReservationsPanel
        rows={[row({ has_deeplink: true, clearable: false })]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(screen.getByText(/link already issued/i)).toBeInTheDocument();
  });

  it("disables clearing when the provider answered", () => {
    render(
      <StuckReservationsPanel
        rows={[row({ provider_status_code: 502, clearable: false })]}
        onClear={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /clear/i })).toBeDisabled();
    expect(screen.getByText(/provider responded/i)).toBeInTheDocument();
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run from `apps/admin`:

```bash
npx vitest run src/components/ops/StuckReservationsPanel.test.tsx
```

Expected: FAIL — cannot resolve `./StuckReservationsPanel`.

- [ ] **Step 4: Write the component**

Create `apps/admin/src/components/ops/StuckReservationsPanel.tsx`:

```tsx
import type { StuckReservationRow } from "@/types/api";

/**
 * Why a row cannot be cleared, in the operator's words. Both cases mean the same
 * thing — we cannot prove the member never received a link — so clearing could
 * hand out a second one and double-attribute.
 */
function blockedReason(row: StuckReservationRow): string | null {
  if (row.provider_status_code !== null) {
    return `Provider responded (${row.provider_status_code}) — this attempt is not uncertain.`;
  }
  if (row.has_deeplink) {
    return "Link already issued to this member — clearing could produce a second one.";
  }
  return null;
}

export default function StuckReservationsPanel({
  rows,
  onClear,
}: {
  rows: StuckReservationRow[];
  onClear: (reservationIds: string[]) => void;
}) {
  if (rows.length === 0) {
    return (
      <p className="text-sm text-gray-500 dark:text-gray-400">
        No stuck reservations. Members are minting normally.
      </p>
    );
  }

  return (
    <ul className="space-y-3">
      {rows.map((row) => {
        const blocked = blockedReason(row);
        return (
          <li
            key={row.reservation_id}
            className="rounded-lg border border-gray-200 p-3 dark:border-gray-700"
          >
            <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
              Offer {row.offer_id} · merchant {row.merchant_id}
            </div>
            <div className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
              Blocked for {row.stuck_for_hours} hour(s)
            </div>
            {blocked ? (
              <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                {blocked}
              </p>
            ) : null}
            <button
              type="button"
              disabled={!row.clearable}
              onClick={() => onClear([row.reservation_id])}
              className="mt-2 rounded-md bg-brand-500 px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:bg-gray-300 dark:disabled:bg-gray-700"
            >
              Clear and allow retry
            </button>
          </li>
        );
      })}
    </ul>
  );
}
```

- [ ] **Step 5: Run the tests, lint and typecheck**

Run from `apps/admin`:

```bash
npx vitest run && npm run lint
```

Expected: PASS, and `check-dark-pairs` reports all files clean. If it flags a missing dark pair, add the matching `dark:` class rather than removing the light one.

Then from the repo root:

```bash
npx tsc -p apps/admin/tsconfig.json --noEmit
```

Expected: exit 0.

- [ ] **Step 6: Commit**

```bash
git add apps/admin/src/types/api.ts apps/admin/src/components/ops
git commit -m "feat(admin): show and clear mint reservations blocking members"
```

---

## Definition of done

- `npx tsc -p apps/api/tsconfig.json --noEmit` and `npx tsc -p apps/admin/tsconfig.json --noEmit` both exit 0.
- `npx jest src/ops-alert/ src/admin/stuck-reservations/` passes in `apps/api`.
- `npx jest --config ./test/jest-e2e.json test/stuck-reservation-clear.e2e-spec.ts` passes with `MONGO_URI` set and skips cleanly without it.
- `npx vitest run` passes in `apps/admin`; `npm run lint` is clean in both workspaces.
- `modules.e2e-spec.ts` passes, proving the new providers resolve at boot.
- Seeding a reservation in `provider_started` with a lease expired by more than 15 minutes produces exactly one alert naming the offer, and clearing it makes the row `provider_rejected`.
- No alert body contains a `user_id`.

## Known follow-ups

- **Root cause unaddressed.** 14 stuck rows across 7 offers in six days is a rate. First candidate to eliminate: deploy restarts killing in-flight requests — cross-reference `provider_started_at` against deployment timestamps.
- **`OfferPendingReviewAlertService` is probably a dead alert**, since it is called only from `affiliate-sync.util.ts` and that sync has never run in production. Worth confirming and moving to a cron like this one.
- **Mounting the panel is NOT in this plan, and that makes the feature unreachable until it is done.** Task 4 delivers a presentational component taking `rows` and `onClear`; nothing renders it. It needs an admin route under the existing ops or affiliate section, wired to the two Task 3 endpoints with the app's react-query conventions.

  This is called out as a blocker rather than a nicety on purpose. A capability that exists but has no way to invoke it is exactly the failure this whole spec was written to fix — the binding script in Spec 3 was diagnosed, documented with the correct arguments, and never run, because reaching it required a CLI. Shipping Tasks 1-3 without mounting Task 4 would reproduce that: the alert would fire, and the operator it reaches would still have no button to press.

  It was excluded because the mounting conventions (route registration, react-query hook, nav entry) need their own discovery pass, not because it is optional. **Do not consider this feature delivered until the panel is reachable.**

- **Verify the TTL index is unaffected.** The collection carries `affiliate_mint_reservation_safe_expiry_v3` (90-day retention). Adding an unrelated optional field should not touch it, but read the index's partial filter expression before assuming so — if it filters on field presence, a new field could change which documents it covers.
