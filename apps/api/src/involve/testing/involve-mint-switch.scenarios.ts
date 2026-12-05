import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { InvolveService } from '../involve.service';
import { MongoInvolveCatalogueSyncAdapter } from '../involve-catalogue-sync.mongo.adapter';
import {
  InvolveMintReservationPort,
  MINT_RESERVATION_LEASE_MS,
  MINT_RESERVATION_REJECTION_COOLDOWN_MS,
} from '../involve-mint-reservation.port';
import type {
  InvolveMintReservationContractHarness,
  ReservationSeedRow,
} from '../involve-mint-reservation.port.contract';
import { AFFILIATE_MINT_RESERVATION_RETENTION_MS } from '../schemas/affiliate-mint-reservation.schema';
import { mintReservationIdOf, textMemberId } from './mint-reservation-rows';

/**
 * #6465 Part 8: `InvolveService` sends every command of the mint
 * reservation lock through `InvolveMintReservationPort`. This suite drives
 * the service's own lock methods, one moved call site at a time, and reads
 * the reservations outside the service. It runs on two stores:
 *
 * - `involve-mint-switch.service.spec.ts` (CI): the in-memory store of
 *   Part 7a, and the MongoDB adapter over an in-memory driver collection;
 * - `involve-mint-switch.service.mongo.spec.ts`: the MongoDB adapter on a
 *   real replica set (`npm run test:mongo`).
 *
 * The service is built with a Deeplink model whose `db.collection` throws,
 * so a lock command that does not go through the port fails here. The
 * service's other ports are stand-ins: they answer what each site needs and
 * hold no reservation.
 *
 * Each case names the service site it drives (main's line in
 * `involve.service.ts` at `583f75e0d`). What the service does with each
 * answer, the 503s, the identity check and the log lines, is pinned here
 * on both stores.
 */

/** A tracking link the service trusts without configuration. */
const LINK = 'https://invol.co/part8-switch';
const OTHER_LINK = 'https://invol.co/part8-other';
const HOLDER = { owner: 'owner-new', attempt: 'attempt-new' };
const RIVAL = { owner: 'owner-rival', attempt: 'attempt-rival' };
const MINUTE = 60_000;
const GRACE_MS = 15 * MINUTE;

type Identity = {
  source: 'involve';
  user_id: Types.ObjectId;
  offer_id: number;
  merchant_id: number;
  destination_hash: string;
  destination_url: string;
};

type Internals = {
  destinationIdentity(dto: object, userId: string): Identity;
  acquireMintReservation(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<Record<string, unknown>>;
  reclaimExpiredUnstartedReservation(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<Record<string, unknown> | null>;
  reclaimPreMintFailedReservation(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<Record<string, unknown> | null>;
  markPreMintFailed(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<boolean>;
  markProviderStarted(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<boolean>;
  fenceProviderRejection(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
    statusCode: number,
    failureCode?: string,
  ): Promise<void>;
  reclaimProviderRejectedReservation(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<Record<string, unknown> | null>;
  reclaimExpiredUncertainProviderStartedReservation(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
  ): Promise<Record<string, unknown> | null>;
  persistProviderResult(
    identity: Identity,
    ownerToken: string,
    attemptToken: string,
    trackedDeeplink: string,
  ): Promise<Record<string, unknown>>;
  finalizePersistedProviderResult(
    dto: object,
    userId: string,
    identity: Identity,
    reservation: Record<string, unknown>,
    fence?: { ownerToken: string; attemptToken: string },
  ): Promise<Record<string, unknown>>;
  markReservationCommitted(
    identity: Identity,
    trackedDeeplink: string,
    status: string,
  ): Promise<void>;
  reconcileProviderSucceededReservationFromCache(
    identity: Identity,
    cached: Record<string, unknown>,
  ): Promise<void>;
  mintWithDistributedReservation(
    dto: object,
    userId: string,
    identity: Identity,
  ): Promise<Record<string, unknown>>;
  logger: { error: (m: string) => void; warn: (m: string) => void };
};

/** A port with some methods replaced; the rest are the store's own. */
function portWith(
  port: InvolveMintReservationPort,
  overrides: Partial<Record<keyof InvolveMintReservationPort, unknown>>,
): InvolveMintReservationPort {
  return Object.assign(Object.create(port), overrides);
}

/**
 * The port with every call recorded by name. The calls reach the store
 * unchanged.
 */
function recordedPort(port: InvolveMintReservationPort): {
  port: InvolveMintReservationPort;
  calls: string[];
} {
  const calls: string[] = [];
  const recorded = new Proxy(port, {
    get(target, key) {
      const member = Reflect.get(target, key, target);
      if (typeof member !== 'function') return member;
      return (...args: unknown[]) => {
        calls.push(String(key));
        return member.apply(target, args);
      };
    },
  });
  return { port: recorded, calls };
}

export function describeInvolveMintSwitch(
  name: string,
  harness: () => InvolveMintReservationContractHarness,
): void {
  describe(`InvolveService on InvolveMintReservationPort (#6465 Part 8): ${name}`, () => {
    let store: InvolveMintReservationContractHarness;
    let member: string;
    let offerId = 80_000;

    const dto = () => ({
      offer_id: offerId,
      merchant_id: offerId + 1,
      deeplink: 'https://merchant.example/part8?coupon=SAFE',
    });

    const clickWrites = {
      createDestinationLink: jest.fn(),
      touchExactDestination: jest.fn(),
    };
    const involveRead = { findExactDestination: jest.fn() };
    const storageIndex = { hasDestinationIdentityIndex: jest.fn() };

    /**
     * The service, over this port. Its Deeplink model hands out no
     * collection: a lock command sent around the port throws.
     */
    function serviceOver(port: InvolveMintReservationPort): Internals {
      const links = {
        db: {
          collection: (collection: string) => {
            throw new Error(
              `InvolveService reached ${collection} itself, not through InvolveMintReservationPort`,
            );
          },
        },
      };
      const service = new InvolveService(
        { get: jest.fn(), set: jest.fn() } as never,
        {} as never,
        links as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        storageIndex as never,
        involveRead as never,
        {} as never,
        clickWrites as never,
        {} as never,
        port,
        new MongoInvolveCatalogueSyncAdapter({} as never, {} as never),
      ) as unknown as Internals;
      jest.spyOn(service.logger, 'error').mockImplementation(() => undefined);
      jest.spyOn(service.logger, 'warn').mockImplementation(() => undefined);
      return service;
    }

    const service = () => serviceOver(store.port());
    const identityOf = (svc: Internals) =>
      svc.destinationIdentity(dto(), member);

    /** A stored row for this identity, with these fields over a reserved row. */
    function rowFor(
      identity: Identity,
      fields: Record<string, unknown>,
    ): ReservationSeedRow {
      const created = new Date(Date.now() - 2 * MINUTE);
      return {
        _id: mintReservationIdOf(identity),
        source: 'involve',
        user_id: member,
        offer_id: identity.offer_id,
        merchant_id: identity.merchant_id,
        destination_hash: identity.destination_hash,
        destination_url: identity.destination_url,
        status: 'reserved',
        owner_token: RIVAL.owner,
        attempt_token: RIVAL.attempt,
        lease_expires_at: new Date(Date.now() + MINUTE),
        expires_at: new Date(
          Date.now() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
        ),
        created_at: created,
        updated_at: created,
        ...fields,
      };
    }

    const storedRow = async (id: string) =>
      (await store.stored()).find((row) => row._id === id);

    /** Runs `act`, and answers the instants just before and after it. */
    async function timed<T>(
      act: () => Promise<T>,
    ): Promise<{ result: T; before: number; after: number }> {
      const before = Date.now();
      const result = await act();
      return { result, before, after: Date.now() };
    }

    const within = (value: unknown, before: number, after: number) => {
      const time = (value as Date).getTime();
      expect(time).toBeGreaterThanOrEqual(before);
      expect(time).toBeLessThanOrEqual(after);
    };

    beforeEach(async () => {
      store = harness();
      await store.reset();
      member = new Types.ObjectId().toHexString();
      offerId += 10;
      clickWrites.createDestinationLink.mockReset();
      clickWrites.touchExactDestination.mockReset();
      involveRead.findExactDestination.mockReset().mockResolvedValue(null);
      storageIndex.hasDestinationIdentityIndex
        .mockReset()
        .mockResolvedValue(true);
      clickWrites.createDestinationLink.mockImplementation(async (input) => ({
        outcome: 'created',
        row: {
          _id: 'link-row',
          source: input.source,
          deeplink: input.deeplink,
          destination_hash: input.destinationHash,
          destination_url: input.destinationUrl,
        },
      }));
    });

    describe('acquireMintReservation (:1708, and the winner read at :1716)', () => {
      it('stores the first take through the port and answers it, the member as hex', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);

        const { result, before, after } = await timed(() =>
          svc.acquireMintReservation(identity, HOLDER.owner, HOLDER.attempt),
        );

        expect(result).toMatchObject({
          _id: id,
          status: 'reserved',
          user_id: member,
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          _id: id,
          source: 'involve',
          user_id: member,
          offer_id: identity.offer_id,
          merchant_id: identity.merchant_id,
          destination_hash: identity.destination_hash,
          destination_url: identity.destination_url,
          status: 'reserved',
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        within(stored!.created_at, before, after);
        const created = (stored!.created_at as Date).getTime();
        expect(stored!.lease_expires_at).toEqual(
          new Date(created + MINT_RESERVATION_LEASE_MS),
        );
        expect(stored!.expires_at).toEqual(
          new Date(created + AFFILIATE_MINT_RESERVATION_RETENTION_MS),
        );
      });

      it('answers the stored winner when the reservation is taken, and writes nothing', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const winner = rowFor(identity, {});
        await store.seed([winner]);

        await expect(
          svc.acquireMintReservation(identity, HOLDER.owner, HOLDER.attempt),
        ).resolves.toMatchObject({
          _id: winner._id,
          user_id: member,
          owner_token: RIVAL.owner,
          attempt_token: RIVAL.attempt,
        });
        expect(await store.stored()).toEqual([winner]);
      });

      it('refuses a stored winner that names another identity with the identity-collision 503', async () => {
        const svc = service();
        const identity = identityOf(svc);
        await store.seed([
          rowFor(identity, { offer_id: identity.offer_id + 5 }),
        ]);

        await expect(
          svc.acquireMintReservation(identity, HOLDER.owner, HOLDER.attempt),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation identity collision',
        });
      });

      it('refuses a stored winner of another member with the identity-collision 503', async () => {
        const svc = service();
        const identity = identityOf(svc);
        await store.seed([
          rowFor(identity, { user_id: new Types.ObjectId().toHexString() }),
        ]);

        await expect(
          svc.acquireMintReservation(identity, HOLDER.owner, HOLDER.attempt),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation identity collision',
        });
      });

      it('maps a store that refuses the take to the 503 "temporarily unavailable"', async () => {
        const svc = serviceOver(store.brokenPort());
        const identity = identityOf(svc);

        await expect(
          svc.acquireMintReservation(identity, HOLDER.owner, HOLDER.attempt),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation is temporarily unavailable',
        });
      });

      it('answers the 503 "conflict" when the duplicate winner is gone by the read', async () => {
        const port = store.port();
        const svc = serviceOver(
          portWith(port, { acquire: async () => ({ outcome: 'duplicate' }) }),
        );

        await expect(
          svc.acquireMintReservation(
            identityOf(svc),
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation conflict',
        });
      });

      it("lets a failed winner read escape as the store's own error, not the take's 503", async () => {
        const port = store.port();
        const readFailure = new Error('winner read refused');
        const svc = serviceOver(
          portWith(port, {
            acquire: async () => ({ outcome: 'duplicate' }),
            findById: async () => {
              throw readFailure;
            },
          }),
        );

        await expect(
          svc.acquireMintReservation(
            identityOf(svc),
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).rejects.toBe(readFailure);
      });
    });

    describe('reclaimExpiredUnstartedReservation (:1733)', () => {
      it('takes over a reserved row whose lease ran out, for the new holder', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, { lease_expires_at: new Date(Date.now() - MINUTE) }),
        ]);

        const { result, before, after } = await timed(() =>
          svc.reclaimExpiredUnstartedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        );

        expect(result).toMatchObject({
          _id: id,
          status: 'reserved',
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        within(stored!.updated_at, before, after);
        expect(stored!.lease_expires_at).toEqual(
          new Date(
            (stored!.updated_at as Date).getTime() + MINT_RESERVATION_LEASE_MS,
          ),
        );
      });

      it('answers null and leaves a reserved row whose lease is live', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {});
        await store.seed([row]);

        await expect(
          svc.reclaimExpiredUnstartedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toBeNull();
        expect(await store.stored()).toEqual([row]);
      });

      it('refuses a reclaimed row of another identity with the identity-collision 503', async () => {
        const svc = service();
        const identity = identityOf(svc);
        await store.seed([
          rowFor(identity, {
            destination_url: 'https://merchant.example/another',
            lease_expires_at: new Date(Date.now() - MINUTE),
          }),
        ]);

        await expect(
          svc.reclaimExpiredUnstartedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation identity collision',
        });
      });
    });

    describe('reclaimPreMintFailedReservation (:1763)', () => {
      it('takes over a pre-mint failure at once and clears the failure', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            status: 'pre_mint_failed',
            pre_mint_failed_at: new Date(Date.now() - MINUTE),
            failure_code: 'upstream_auth_failed',
          }),
        ]);

        await expect(
          svc.reclaimPreMintFailedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toMatchObject({
          _id: id,
          status: 'reserved',
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        const stored = await storedRow(id);
        expect(stored).toMatchObject({ status: 'reserved' });
        expect(stored).not.toHaveProperty('failure_code');
        expect(stored).not.toHaveProperty('pre_mint_failed_at');
      });

      it('answers null for a reserved row', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {});
        await store.seed([row]);

        await expect(
          svc.reclaimPreMintFailedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toBeNull();
        expect(await store.stored()).toEqual([row]);
      });
    });

    describe('markPreMintFailed (:1797)', () => {
      it("records the holder's failure before the provider", async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            owner_token: HOLDER.owner,
            attempt_token: HOLDER.attempt,
          }),
        ]);

        const { result, before, after } = await timed(() =>
          svc.markPreMintFailed(identity, HOLDER.owner, HOLDER.attempt),
        );

        expect(result).toBe(true);
        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          status: 'pre_mint_failed',
          failure_code: 'upstream_auth_failed',
        });
        within(stored!.pre_mint_failed_at, before, after);
        expect(stored!.updated_at).toEqual(stored!.pre_mint_failed_at);
        expect(stored!.expires_at).toEqual(
          new Date(
            (stored!.pre_mint_failed_at as Date).getTime() +
              AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
        );
      });

      it('answers false and leaves a row another take holds', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {});
        await store.seed([row]);

        await expect(
          svc.markPreMintFailed(identity, HOLDER.owner, HOLDER.attempt),
        ).resolves.toBe(false);
        expect(await store.stored()).toEqual([row]);
      });
    });

    describe('markProviderStarted (:1826)', () => {
      it('fences the provider call for the holder: started, and no retention left', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            owner_token: HOLDER.owner,
            attempt_token: HOLDER.attempt,
          }),
        ]);

        await expect(
          svc.markProviderStarted(identity, HOLDER.owner, HOLDER.attempt),
        ).resolves.toBe(true);
        const stored = await storedRow(id);
        expect(stored).toMatchObject({ status: 'provider_started' });
        expect(stored).not.toHaveProperty('expires_at');
      });

      it("answers false once the holder's lease has run out", async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
          lease_expires_at: new Date(Date.now() - 1_000),
        });
        await store.seed([row]);

        await expect(
          svc.markProviderStarted(identity, HOLDER.owner, HOLDER.attempt),
        ).resolves.toBe(false);
        expect(await store.stored()).toEqual([row]);
      });
    });

    describe('markProviderRejected (:1917), through fenceProviderRejection', () => {
      it('records the refusal with its status, its code and the cooldown as the lease', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            status: 'provider_started',
            provider_started_at: new Date(Date.now() - 1_000),
            owner_token: HOLDER.owner,
            attempt_token: HOLDER.attempt,
          }),
        ]);

        const { before, after } = await timed(() =>
          svc.fenceProviderRejection(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
            404,
          ),
        );

        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          status: 'provider_rejected',
          provider_status_code: 404,
          failure_code: 'provider_offer_not_found',
        });
        within(stored!.provider_rejected_at, before, after);
        expect(stored!.lease_expires_at).toEqual(
          new Date(
            (stored!.provider_rejected_at as Date).getTime() +
              MINT_RESERVATION_REJECTION_COOLDOWN_MS,
          ),
        );
      });

      it('records the failure code it is given over the one the status names', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            status: 'provider_started',
            provider_started_at: new Date(Date.now() - 1_000),
            owner_token: HOLDER.owner,
            attempt_token: HOLDER.attempt,
          }),
        ]);

        await svc.fenceProviderRejection(
          identity,
          HOLDER.owner,
          HOLDER.attempt,
          200,
          'provider_untrusted_tracking_url',
        );

        expect(await storedRow(id)).toMatchObject({
          provider_status_code: 200,
          failure_code: 'provider_untrusted_tracking_url',
        });
      });

      it('answers the 503 "could not be durably fenced" when another take holds the row', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {
          status: 'provider_started',
          provider_started_at: new Date(Date.now() - 1_000),
        });
        await store.seed([row]);

        await expect(
          svc.fenceProviderRejection(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
            404,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate provider rejection could not be durably fenced',
        });
        expect(await store.stored()).toEqual([row]);
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_cas_miss'),
        );
      });

      it('answers the same 503 when the store refuses the write', async () => {
        const svc = serviceOver(store.brokenPort());

        await expect(
          svc.fenceProviderRejection(
            identityOf(svc),
            HOLDER.owner,
            HOLDER.attempt,
            404,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate provider rejection could not be durably fenced',
        });
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_write_error'),
        );
      });
    });

    describe('reclaimProviderRejectedReservation (:1949)', () => {
      it('takes over a refusal whose cooldown has passed, and clears the refusal', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            status: 'provider_rejected',
            provider_started_at: new Date(Date.now() - 2 * MINUTE),
            provider_rejected_at: new Date(Date.now() - MINUTE),
            provider_status_code: 404,
            failure_code: 'provider_offer_not_found',
            lease_expires_at: new Date(Date.now() - 1_000),
          }),
        ]);

        await expect(
          svc.reclaimProviderRejectedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toMatchObject({
          _id: id,
          status: 'reserved',
          owner_token: HOLDER.owner,
        });
        const stored = await storedRow(id);
        expect(stored).not.toHaveProperty('provider_status_code');
        expect(stored).not.toHaveProperty('provider_rejected_at');
      });

      it('answers null inside the cooldown', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {
          status: 'provider_rejected',
          provider_rejected_at: new Date(Date.now() - 1_000),
          provider_status_code: 404,
          failure_code: 'provider_offer_not_found',
          lease_expires_at: new Date(Date.now() + 20_000),
        });
        await store.seed([row]);

        await expect(
          svc.reclaimProviderRejectedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toBeNull();
        expect(await store.stored()).toEqual([row]);
      });
    });

    describe('reclaimExpiredUncertainProviderStartedReservation (:2000)', () => {
      const uncertain = (identity: Identity, leaseEndedAgo: number) =>
        rowFor(identity, {
          status: 'provider_started',
          provider_started_at: new Date(Date.now() - leaseEndedAgo - MINUTE),
          lease_expires_at: new Date(Date.now() - leaseEndedAgo),
          expires_at: undefined,
        });

      it('thaws an uncertain start once the stuck grace has passed and no link is cached', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        const row = uncertain(identity, GRACE_MS + MINUTE);
        delete row.expires_at;
        await store.seed([row]);

        await expect(
          svc.reclaimExpiredUncertainProviderStartedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toMatchObject({
          _id: id,
          status: 'reserved',
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
        });
        expect(await storedRow(id)).not.toHaveProperty('provider_started_at');
      });

      it('answers null and leaves the fence inside the stuck grace', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = uncertain(identity, MINUTE);
        delete row.expires_at;
        await store.seed([row]);

        await expect(
          svc.reclaimExpiredUncertainProviderStartedReservation(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
          ),
        ).resolves.toBeNull();
        expect(await store.stored()).toEqual([row]);
      });
    });

    describe('persistProviderResult (:2046)', () => {
      const started = (identity: Identity) =>
        rowFor(identity, {
          status: 'provider_started',
          provider_started_at: new Date(Date.now() - 1_000),
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
          expires_at: undefined,
        });

      it("stores the provider's link for the holder and answers the row", async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        const row = started(identity);
        delete row.expires_at;
        await store.seed([row]);

        const { result, before, after } = await timed(() =>
          svc.persistProviderResult(
            identity,
            HOLDER.owner,
            HOLDER.attempt,
            LINK,
          ),
        );

        expect(result).toMatchObject({
          _id: id,
          status: 'provider_succeeded',
          tracked_deeplink: LINK,
          user_id: member,
        });
        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          status: 'provider_succeeded',
          tracked_deeplink: LINK,
        });
        within(stored!.provider_succeeded_at, before, after);
        expect(stored!.updated_at).toEqual(stored!.provider_succeeded_at);
      });

      it('answers the 503 "retry is unsafe" and stores no link when another take holds the row', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = started(identity);
        delete row.expires_at;
        await store.seed([row]);

        await expect(
          svc.persistProviderResult(identity, RIVAL.owner, RIVAL.attempt, LINK),
        ).rejects.toMatchObject({
          status: 503,
          message:
            'Affiliate provider result could not be durably fenced; retry is unsafe',
        });
        expect(await store.stored()).toEqual([row]);
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_cas_miss'),
        );
      });

      it('tries a refused write three times, each with its own Date object, then answers the 503', async () => {
        const broken = store.brokenPort();
        const times: Date[] = [];
        const svc = serviceOver(
          portWith(broken, {
            persistProviderResult: (...args: unknown[]) => {
              times.push(args[3] as Date);
              return broken.persistProviderResult(
                ...(args as Parameters<
                  InvolveMintReservationPort['persistProviderResult']
                >),
              );
            },
          }),
        );

        await expect(
          svc.persistProviderResult(
            identityOf(svc),
            HOLDER.owner,
            HOLDER.attempt,
            LINK,
          ),
        ).rejects.toMatchObject({
          status: 503,
          message:
            'Affiliate provider result could not be durably fenced; retry is unsafe',
        });
        expect(times).toHaveLength(3);
        expect(new Set(times).size).toBe(3);
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_write_error'),
        );
      });
    });

    describe('finalizePersistedProviderResult: the durable read (:2123) and the commit (:2202)', () => {
      const succeeded = (identity: Identity, fields = {}) =>
        rowFor(identity, {
          status: 'provider_succeeded',
          provider_started_at: new Date(Date.now() - 2_000),
          provider_succeeded_at: new Date(Date.now() - 1_000),
          tracked_deeplink: LINK,
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
          ...fields,
        });

      it("caches the holder's durable link, commits it, and answers the cached row", async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        const row = succeeded(identity);
        await store.seed([row]);

        const { result, before, after } = await timed(() =>
          svc.finalizePersistedProviderResult(dto(), member, identity, row, {
            ownerToken: HOLDER.owner,
            attemptToken: HOLDER.attempt,
          }),
        );

        expect(result).toMatchObject({ deeplink: LINK });
        expect(clickWrites.createDestinationLink).toHaveBeenCalledTimes(1);
        const stored = await storedRow(id);
        expect(stored).toMatchObject({
          status: 'committed',
          tracked_deeplink: LINK,
        });
        within(stored!.committed_at, before, after);
        expect(stored!.updated_at).toEqual(stored!.committed_at);
        expect(stored!.expires_at).toEqual(
          new Date(
            (stored!.committed_at as Date).getTime() +
              AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
        );
      });

      it('answers the 503 "completion fence was lost" and caches nothing when another take holds the result', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = succeeded(identity, {
          owner_token: RIVAL.owner,
          attempt_token: RIVAL.attempt,
        });
        await store.seed([row]);

        await expect(
          svc.finalizePersistedProviderResult(dto(), member, identity, row, {
            ownerToken: HOLDER.owner,
            attemptToken: HOLDER.attempt,
          }),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate provider result completion fence was lost',
        });
        expect(clickWrites.createDestinationLink).not.toHaveBeenCalled();
        expect(await store.stored()).toEqual([row]);
      });

      it("completes a rival's durable link without a fence", async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        const row = succeeded(identity, {
          owner_token: RIVAL.owner,
          attempt_token: RIVAL.attempt,
        });
        await store.seed([row]);

        await expect(
          svc.finalizePersistedProviderResult(dto(), member, identity, row),
        ).resolves.toMatchObject({ deeplink: LINK });
        expect(await storedRow(id)).toMatchObject({ status: 'committed' });
      });

      it('answers the 503 "fence was lost" when the stored row holds another link', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = succeeded(identity, { tracked_deeplink: OTHER_LINK });
        await store.seed([row]);

        await expect(
          svc.finalizePersistedProviderResult(
            dto(),
            member,
            identity,
            { ...row, tracked_deeplink: LINK },
            { ownerToken: HOLDER.owner, attemptToken: HOLDER.attempt },
          ),
        ).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate provider result completion fence was lost',
        });
        expect(await store.stored()).toEqual([row]);
      });

      it('still answers the cached row when the commit is refused, and logs it', async () => {
        const port = store.port();
        const svc = serviceOver(
          portWith(port, {
            markReservationCommitted: async () => {
              throw new Error('commit refused');
            },
          }),
        );
        const identity = identityOf(svc);
        const row = succeeded(identity);
        await store.seed([row]);

        await expect(
          svc.finalizePersistedProviderResult(dto(), member, identity, row, {
            ownerToken: HOLDER.owner,
            attemptToken: HOLDER.attempt,
          }),
        ).resolves.toMatchObject({ deeplink: LINK });
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('stage=reservation_commit'),
        );
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_write_error'),
        );
      });
    });

    describe('markReservationCommitted (:2202)', () => {
      it('logs a commit that matched no row, and throws nothing', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = rowFor(identity, {});
        await store.seed([row]);

        await expect(
          svc.markReservationCommitted(identity, LINK, 'provider_succeeded'),
        ).resolves.toBeUndefined();
        expect(await store.stored()).toEqual([row]);
        expect(svc.logger.error).toHaveBeenCalledWith(
          expect.stringContaining('error_class=reservation_cas_miss'),
        );
      });

      it('commits a result held by a rival, and logs nothing', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          rowFor(identity, {
            status: 'provider_succeeded',
            tracked_deeplink: LINK,
          }),
        ]);

        await svc.markReservationCommitted(
          identity,
          LINK,
          'provider_succeeded',
        );

        expect(await storedRow(id)).toMatchObject({ status: 'committed' });
        expect(svc.logger.error).not.toHaveBeenCalled();
      });
    });

    describe('reconcileProviderSucceededReservationFromCache (:2249)', () => {
      const succeeded = (identity: Identity, fields = {}) =>
        rowFor(identity, {
          status: 'provider_succeeded',
          tracked_deeplink: LINK,
          ...fields,
        });

      it('commits a succeeded reservation whose link the cache holds', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([succeeded(identity)]);

        const { before, after } = await timed(() =>
          svc.reconcileProviderSucceededReservationFromCache(identity, {
            deeplink: LINK,
          }),
        );

        const stored = await storedRow(id);
        expect(stored).toMatchObject({ status: 'committed' });
        within(stored!.committed_at, before, after);
        expect(stored!.updated_at).toEqual(stored!.committed_at);
        expect(stored!.expires_at).toEqual(
          new Date(
            (stored!.committed_at as Date).getTime() +
              AFFILIATE_MINT_RESERVATION_RETENTION_MS,
          ),
        );
      });

      it('leaves a succeeded reservation of another member', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = succeeded(identity, {
          user_id: new Types.ObjectId().toHexString(),
        });
        await store.seed([row]);

        await svc.reconcileProviderSucceededReservationFromCache(identity, {
          deeplink: LINK,
        });

        expect(await store.stored()).toEqual([row]);
      });

      it('leaves a reservation that holds another link', async () => {
        const svc = service();
        const identity = identityOf(svc);
        const row = succeeded(identity, { tracked_deeplink: OTHER_LINK });
        await store.seed([row]);

        await svc.reconcileProviderSucceededReservationFromCache(identity, {
          deeplink: LINK,
        });

        expect(await store.stored()).toEqual([row]);
      });

      it('swallows a refused write and warns', async () => {
        const svc = serviceOver(store.brokenPort());

        await expect(
          svc.reconcileProviderSucceededReservationFromCache(identityOf(svc), {
            deeplink: LINK,
          }),
        ).resolves.toBeUndefined();
        expect(svc.logger.warn).toHaveBeenCalledWith(
          'Affiliate reservation cache reconciliation failed; it will retry on the next cache hit.',
        );
      });
    });

    describe('mintWithDistributedReservation: the poll read (:2663)', () => {
      it("waits on a rival's live take and serves the rival's link once it is stored", async () => {
        const port = store.port();
        const svc = serviceOver(port);
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([rowFor(identity, {})]);

        const mint = svc.mintWithDistributedReservation(
          dto(),
          member,
          identity,
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        const rival = { ownerToken: RIVAL.owner, attemptToken: RIVAL.attempt };
        await expect(
          port.markProviderStarted(id, rival, new Date()),
        ).resolves.toBe(true);
        await expect(
          port.persistProviderResult(id, rival, LINK, new Date()),
        ).resolves.toMatchObject({ status: 'provider_succeeded' });

        await expect(mint).resolves.toMatchObject({ deeplink: LINK });
        expect(clickWrites.createDestinationLink).toHaveBeenCalledTimes(1);
        expect(await storedRow(id)).toMatchObject({ status: 'committed' });
      });

      it('answers the 503 "disappeared" when the reservation is gone at the poll', async () => {
        const svc = service();
        const identity = identityOf(svc);
        await store.seed([rowFor(identity, {})]);

        const mint = svc.mintWithDistributedReservation(
          dto(),
          member,
          identity,
        );
        await new Promise((resolve) => setTimeout(resolve, 60));
        await store.reset();

        await expect(mint).rejects.toMatchObject({
          status: 503,
          message: 'Affiliate mint reservation disappeared',
        });
      });
    });

    describe('a reservation whose member id is stored as text or null (main: identity check throws a TypeError, a 500)', () => {
      // On main `assertReservationMatches` calls `user_id.equals(...)`, which a
      // stored text id or a stored null cannot answer: it throws a TypeError,
      // which the global filter answers as a 500. No such row reaches
      // completion, the cache or the cache-hit repair. The port answers that
      // id as null, and the service refuses the row with the same TypeError,
      // not a 503: Stage 1 keeps main's response.
      const COLLISION = {
        status: 503,
        message: 'Affiliate mint reservation identity collision',
      };
      const refusedAsMainDid = async (call: Promise<unknown>) => {
        const error = await call.then(
          () => undefined,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(TypeError);
        expect(error).not.toBeInstanceOf(HttpException);
      };
      const succeeded = (identity: Identity, fields = {}) =>
        rowFor(identity, {
          status: 'provider_succeeded',
          provider_started_at: new Date(Date.now() - 2_000),
          provider_succeeded_at: new Date(Date.now() - 1_000),
          tracked_deeplink: LINK,
          owner_token: HOLDER.owner,
          attempt_token: HOLDER.attempt,
          ...fields,
        });

      it('refuses the stored winner at the first read, and sends no command after it', async () => {
        const { port, calls } = recordedPort(store.port());
        const svc = serviceOver(port);
        const identity = identityOf(svc);
        await store.seed([
          succeeded(identity, { user_id: textMemberId(member) }),
        ]);
        const before = await store.stored();

        await refusedAsMainDid(
          svc.mintWithDistributedReservation(dto(), member, identity),
        );

        expect(calls).toEqual(['acquire', 'findById']);
        expect(clickWrites.createDestinationLink).not.toHaveBeenCalled();
        expect(await store.stored()).toEqual(before);
      });

      it('refuses the durable read of such a row, and caches, commits and repairs nothing', async () => {
        const { port, calls } = recordedPort(store.port());
        const svc = serviceOver(port);
        const identity = identityOf(svc);
        await store.seed([
          succeeded(identity, { user_id: textMemberId(member) }),
        ]);
        const before = await store.stored();

        await refusedAsMainDid(
          svc.finalizePersistedProviderResult(
            dto(),
            member,
            identity,
            succeeded(identity),
            { ownerToken: HOLDER.owner, attemptToken: HOLDER.attempt },
          ),
        );

        expect(calls).toEqual(['findDurableResult']);
        expect(clickWrites.createDestinationLink).not.toHaveBeenCalled();
        expect(await store.stored()).toEqual(before);
      });

      it('refuses a reservation read through the port as such, before the durable read', async () => {
        const { port, calls } = recordedPort(store.port());
        const svc = serviceOver(port);
        const identity = identityOf(svc);
        const id = mintReservationIdOf(identity);
        await store.seed([
          succeeded(identity, { user_id: textMemberId(member) }),
        ]);
        const read = await port.findById(id);
        calls.length = 0;

        await refusedAsMainDid(
          svc.finalizePersistedProviderResult(dto(), member, identity, read!),
        );

        expect(calls).toEqual([]);
        expect(clickWrites.createDestinationLink).not.toHaveBeenCalled();
      });

      it('refuses a stored winner whose member id is null the same way', async () => {
        const { port, calls } = recordedPort(store.port());
        const svc = serviceOver(port);
        const identity = identityOf(svc);
        await store.seed([succeeded(identity, { user_id: null })]);
        const before = await store.stored();

        await refusedAsMainDid(
          svc.mintWithDistributedReservation(dto(), member, identity),
        );

        expect(calls).toEqual(['acquire', 'findById']);
        expect(clickWrites.createDestinationLink).not.toHaveBeenCalled();
        expect(await store.stored()).toEqual(before);
      });

      it('answers the 503 first when the source differs as well, as main did', async () => {
        const svc = serviceOver(store.port());
        const identity = identityOf(svc);
        await store.seed([
          succeeded(identity, {
            source: 'other' as never,
            user_id: textMemberId(member),
          }),
        ]);

        await expect(
          svc.mintWithDistributedReservation(dto(), member, identity),
        ).rejects.toMatchObject(COLLISION);
      });
    });
  });
}
