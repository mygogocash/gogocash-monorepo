import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import {
  PartnerCircuitBreakerService,
  type PartnerCircuitBreakerContext,
} from './partner-circuit-breaker.service';
import { MongoPartnerCircuitBreakerEventAdapter } from './partner-circuit-breaker-event.mongo.adapter';
import { PartnerCircuitBreakerEventPort } from './partner-circuit-breaker-event.port';

/**
 * Minimal Mongoose model stand-in — records rows in memory so the spec
 * can assert both "the breaker returned quarantine" AND "a durable row
 * was written". Same shape as the partner-credential spec's in-memory
 * model but only exposes what this service uses (create + a couple of
 * read helpers for assertions).
 */
class InMemoryBreakerModel {
  public readonly rows: Array<Record<string, unknown>> = [];
  public shouldThrowOnCreate = false;

  create = jest.fn(async (arg: Record<string, unknown>) => {
    if (this.shouldThrowOnCreate) {
      throw new Error('mongo unreachable');
    }
    const row = {
      ...arg,
      _id: new Types.ObjectId(),
      created_at: new Date(),
    };
    this.rows.push(row);
    return row;
  });
}

async function makeService(
  model: InMemoryBreakerModel,
): Promise<PartnerCircuitBreakerService> {
  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      PartnerCircuitBreakerService,
      {
        provide: PartnerCircuitBreakerEventPort,
        useValue: new MongoPartnerCircuitBreakerEventAdapter(model as never),
      },
    ],
  }).compile();
  return moduleRef.get(PartnerCircuitBreakerService);
}

/** Deterministic accepted-today accessor for tests. */
function acceptedTodayIs(value: number) {
  return jest.fn(async () => value);
}

const FROZEN_NOW = new Date('2026-07-28T12:00:00.000Z');

/** Build a minimal context with the callbacks a test cares about. */
function ctx(
  overrides: Partial<PartnerCircuitBreakerContext> = {},
): PartnerCircuitBreakerContext {
  return {
    getAcceptedPointsToday: acceptedTodayIs(0),
    dailyPointCap: null,
    env: {},
    now: FROZEN_NOW,
    ...overrides,
  };
}

describe('PartnerCircuitBreakerService.evaluate', () => {
  let model: InMemoryBreakerModel;
  let service: PartnerCircuitBreakerService;

  beforeEach(async () => {
    model = new InMemoryBreakerModel();
    service = await makeService(model);
  });

  describe('kill switch', () => {
    it('given the partner is kill-switched > then quarantines and records a kill_switch row', async () => {
      // The kill switch is the operator's emergency brake. It MUST short-
      // circuit before any cap accounting runs, and it MUST write a
      // durable row so an on-call can prove the trip happened.
      const decision = await service.evaluate(
        {
          partner_key: 'minipay',
          action_key: 'ecosystem_interaction',
          attempted_points: 42,
          detail: 'from ingest batch #abc',
        },
        ctx({ env: { PARTNER_MINIPAY_ENABLED: 'false' } }),
      );

      expect(decision.outcome).toBe('quarantine');
      if (decision.outcome === 'quarantine') {
        expect(decision.reason).toBe('kill_switch');
        expect(decision.breaker_event_id).toBeTruthy();
      }
      expect(model.rows).toHaveLength(1);
      expect(model.rows[0]).toMatchObject({
        partner_key: 'minipay',
        reason: 'kill_switch',
        action_key: null, // kill_switch is partner-wide, not per-action
        day_utc: null, // kill_switch trips are not day-scoped
        attempted_points: 0,
        cap_points: null,
      });
    });

    it('given a typo in the kill-switch env var > then the partner is NOT silently disabled', async () => {
      // The fail-open-on-typo property is the reason the kill switch has
      // its own dedicated spec. This test is here in the breaker suite
      // because the *combined* behaviour is what matters: a typo must
      // not surface as a quarantine decision (which would blackhole real
      // ingest) — it must accept.
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 10 },
        ctx({ env: { PARTNER_MINIPAY_ENABLE: 'false' } }), // missing D
      );
      expect(decision.outcome).toBe('accept');
      expect(model.rows).toHaveLength(0);
    });
  });

  describe('daily point cap', () => {
    it('given the cap would be exceeded > then quarantines and records a daily_point_cap_exhausted row', async () => {
      // 500-point starting cap from the ADR. 480 already accepted + 30
      // attempted = 510 > 500 → trip.
      const decision = await service.evaluate(
        {
          partner_key: 'minipay',
          action_key: 'ecosystem_interaction',
          attempted_points: 30,
        },
        ctx({
          getAcceptedPointsToday: acceptedTodayIs(480),
          dailyPointCap: 500,
        }),
      );

      expect(decision.outcome).toBe('quarantine');
      if (decision.outcome === 'quarantine') {
        expect(decision.reason).toBe('daily_point_cap_exhausted');
      }
      expect(model.rows).toHaveLength(1);
      expect(model.rows[0]).toMatchObject({
        partner_key: 'minipay',
        action_key: 'ecosystem_interaction',
        reason: 'daily_point_cap_exhausted',
        day_utc: '2026-07-28',
        attempted_points: 30,
        cap_points: 500,
      });
    });

    it('given the cap would be exactly met > then accepts (>, not >=)', async () => {
      // Off-by-one boundary matters: the cap is the ceiling, not the
      // last-permitted-value-minus-one. A 500-point cap with 480
      // already accepted must still let a 20-point attempt through.
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 20 },
        ctx({
          getAcceptedPointsToday: acceptedTodayIs(480),
          dailyPointCap: 500,
        }),
      );
      expect(decision.outcome).toBe('accept');
      expect(model.rows).toHaveLength(0);
    });

    it("given daily_point_cap is null (uncapped) > then accepts regardless of today's total", async () => {
      // `null` = uncapped. This test guards against a refactor that
      // starts treating `null` as `0` and silently quarantines every
      // partner that hasn't opted into a cap.
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 10_000 },
        ctx({
          getAcceptedPointsToday: acceptedTodayIs(999_999),
          dailyPointCap: null,
        }),
      );
      expect(decision.outcome).toBe('accept');
      expect(model.rows).toHaveLength(0);
    });

    it('given daily_point_cap is 0 (fully paused) > then any positive attempt quarantines', async () => {
      // An operator can zero-out the cap to freeze ingest for one
      // partner without touching the kill switch (kill switch is the
      // audit-trail-heavier tool). Zero must behave as "no points may
      // book today", not "unlimited".
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 1 },
        ctx({
          getAcceptedPointsToday: acceptedTodayIs(0),
          dailyPointCap: 0,
        }),
      );
      expect(decision.outcome).toBe('quarantine');
      if (decision.outcome === 'quarantine') {
        expect(decision.reason).toBe('daily_point_cap_exhausted');
      }
    });

    it('given kill switch trips first > then daily-cap accounting is not consulted', async () => {
      // Order matters: if kill switch AND cap both fire, we record
      // kill_switch (louder signal, no day bucket). The accessor must
      // not be called — a stray call to a Phase-6-owned collection when
      // the operator has kill-switched would fire an alert the operator
      // did not intend.
      const acceptedToday = acceptedTodayIs(0);
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 1 },
        ctx({
          env: { PARTNER_MINIPAY_ENABLED: 'false' },
          getAcceptedPointsToday: acceptedToday,
          dailyPointCap: 500,
        }),
      );
      expect(decision.outcome).toBe('quarantine');
      if (decision.outcome === 'quarantine') {
        expect(decision.reason).toBe('kill_switch');
      }
      expect(acceptedToday).not.toHaveBeenCalled();
    });
  });

  describe('normal path', () => {
    it('given kill switch is off and cap is not near > then accepts without writing a row', async () => {
      // The happy path — asserting no persistence keeps the breaker
      // collection cheap (a runaway partner should not produce a row
      // per accepted event, only per quarantine).
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 5 },
        ctx({
          getAcceptedPointsToday: acceptedTodayIs(10),
          dailyPointCap: 500,
        }),
      );
      expect(decision.outcome).toBe('accept');
      expect(model.rows).toHaveLength(0);
    });

    it('given the partner key is uppercase or padded > then normalises before lookup', async () => {
      // Partner keys are canonically lowercase in Mongo. If the breaker
      // reads `PARTNER_MINIPAY_ENABLED` for `Minipay` but the caller
      // saved rows under `minipay`, an operator would flip the switch
      // and see no effect.
      const decision = await service.evaluate(
        { partner_key: '  MiniPay  ', attempted_points: 1 },
        ctx({ env: { PARTNER_MINIPAY_ENABLED: 'false' } }),
      );
      expect(decision.outcome).toBe('quarantine');
      expect(model.rows[0]?.partner_key).toBe('minipay');
    });
  });

  describe('durability', () => {
    it('given the breaker DB write fails > then still returns quarantine with a synthetic id', async () => {
      // Availability constraint: a Mongo blip must not convert a
      // legitimate quarantine into an `accept`. We already emitted the
      // log line, and the caller can still route the event to the
      // quarantine bucket using the synthetic id.
      model.shouldThrowOnCreate = true;
      const decision = await service.evaluate(
        { partner_key: 'minipay', attempted_points: 1 },
        ctx({ env: { PARTNER_MINIPAY_ENABLED: 'false' } }),
      );
      expect(decision.outcome).toBe('quarantine');
      if (decision.outcome === 'quarantine') {
        expect(decision.reason).toBe('kill_switch');
        expect(decision.breaker_event_id).toMatch(/^ephemeral-/);
      }
    });
  });

  describe('input validation', () => {
    it('rejects a negative attempted_points (cannot silently be treated as 0)', async () => {
      await expect(
        service.evaluate(
          { partner_key: 'minipay', attempted_points: -1 },
          ctx(),
        ),
      ).rejects.toThrow(/attempted_points/);
    });

    it('rejects an empty partner_key (cannot silently blackhole)', async () => {
      await expect(
        service.evaluate(
          { partner_key: '   ', attempted_points: 1 },
          ctx({ env: { PARTNER_MINIPAY_ENABLED: 'false' } }),
        ),
      ).rejects.toThrow(/partner_key/);
    });
  });
});
