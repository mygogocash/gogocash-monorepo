import { Types } from 'mongoose';

import {
  CLIENT_REPORTABLE_REFERRAL_STEPS,
  REFERRAL_VISIT_STEPS,
  isClientReportableReferralStep,
  isReferralVisitStep,
  recordReferralVisitStep,
  referralVisitFurthestStep,
} from './referral-visit';
import { MongoReferralAdapter } from './referral.mongo.adapter';

const VIEW_ID = 'c:abc123def456';
const NOW = new Date('2026-09-15T04:00:00.000Z'); // 11:00 in Bangkok
const MS_DAY = 86_400_000;

/* #6467 Part 6: the helper writes through the port, here over the mocks. */
function withPort<D extends { visitModel: unknown; funnelModel: unknown }>(
  deps: D,
) {
  return { ...deps, referrals: MongoReferralAdapter.over(deps) };
}

function models(before: { steps_reached?: string[] } | null = null) {
  return withPort({
    visitModel: { findOneAndUpdate: jest.fn().mockResolvedValue(before) },
    funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
  });
}

function baseInput() {
  return {
    consentGranted: false,
    device: 'iphone' as const,
    linkShape: 'ref' as const,
    now: NOW,
    referralCode: 'K7M2QX',
    step: 'link_opened' as const,
    viewId: VIEW_ID,
  };
}

describe('referral visit steps', () => {
  it('given the vocabulary > then it runs landing to signup in order', () => {
    expect(REFERRAL_VISIT_STEPS).toEqual([
      'link_opened',
      'inviter_shown',
      'consent_shown',
      'consent_declined',
      'consent_accepted',
      'signup_started',
      'signup_completed',
      'phone_verified',
      'first_activation',
      'first_conversion_approved',
    ]);
  });

  it('given steps in any order > then the furthest one is the dead spot', () => {
    expect(referralVisitFurthestStep(['consent_shown', 'link_opened'])).toBe(
      'consent_shown',
    );
    expect(
      referralVisitFurthestStep([
        'signup_started',
        'link_opened',
        'consent_accepted',
      ]),
    ).toBe('signup_started');
  });

  /*
   * Declining then accepting is a real path: a friend closes the box, thinks,
   * and ticks it. They ended up accepting, so accepting has to outrank the
   * refusal or the funnel would file a converted friend as a refusal forever.
   */
  it('given a decline followed by an accept > then the accept is the furthest', () => {
    expect(
      referralVisitFurthestStep(['consent_declined', 'consent_accepted']),
    ).toBe('consent_accepted');
  });

  it('given nothing or junk > then there is no furthest step', () => {
    expect(referralVisitFurthestStep([])).toBeNull();
    expect(referralVisitFurthestStep(['nonsense'])).toBeNull();
  });

  it('given an unknown value > then it is not a step', () => {
    expect(isReferralVisitStep('link_opened')).toBe(true);
    expect(isReferralVisitStep('made_up')).toBe(false);
    expect(isReferralVisitStep(null)).toBe(false);
  });
});

describe('client-reportable steps', () => {
  it('given the list > then it is only what a browser can honestly observe', () => {
    expect(CLIENT_REPORTABLE_REFERRAL_STEPS).toEqual([
      'consent_shown',
      'consent_declined',
      'consent_accepted',
      'signup_started',
    ]);
  });

  /*
   * The endpoint carrying these is public, so the allow-list IS the security
   * boundary. `signup_completed` is the one claim that must never be takeable
   * from a caller: it is the difference between a stranger and a member, and a
   * client able to assert it could manufacture members in the funnel who never
   * created an account.
   */
  it('given the two steps the server owns > then a client may not report them', () => {
    expect(isClientReportableReferralStep('signup_completed')).toBe(false);
    expect(isClientReportableReferralStep('inviter_shown')).toBe(false);
  });

  /*
   * `link_opened` belongs to the landing beacon, which decides `resolved` at the
   * same moment. Letting it in here would split one arrival across two writers.
   */
  it('given the landing step > then a client may not report it here either', () => {
    expect(isClientReportableReferralStep('link_opened')).toBe(false);
  });

  it('given a step a browser can see > then it is allowed', () => {
    expect(isClientReportableReferralStep('consent_declined')).toBe(true);
    expect(isClientReportableReferralStep('signup_started')).toBe(true);
  });

  it('given junk > then it is refused', () => {
    expect(isClientReportableReferralStep('made_up')).toBe(false);
    expect(isClientReportableReferralStep(null)).toBe(false);
  });
});

describe('recordReferralVisitStep', () => {
  /*
   * The visitor write refuses a record already linked to an account, so it can
   * never put an expiry back on one. See the describe block at the end of this
   * file for what happens to a linked record instead.
   */
  it('given a landing > then the visit is written against the view id and code, for a visitor record only', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [filter] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({
      converted_user_id: { $exists: false },
      referral_code: 'K7M2QX',
      view_id: VIEW_ID,
    });
  });

  it('given a landing > then the expiry is ninety days from THIS click', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toEqual(
      new Date(NOW.getTime() + 90 * MS_DAY),
    );
  });

  /*
   * The founder's rolling ninety days. A friend who comes back on day eighty is
   * still deciding; their trail must not vanish under them on day ninety.
   */
  it('given a second click much later > then the expiry moves forward again', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    const later = new Date(NOW.getTime() + 80 * MS_DAY);
    await recordReferralVisitStep(deps, { ...baseInput(), now: later });

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toEqual(
      new Date(later.getTime() + 90 * MS_DAY),
    );
  });

  it('given the device > then it is stored as the bucket it arrived as', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.device).toBe('iphone');
    expect(update.$addToSet).toEqual({ steps_reached: 'link_opened' });
  });

  /*
   * The founder's rule for a friend who has not ticked the box: device, dead
   * spot, and the refusal itself — and nothing else. No timed trail.
   */
  it('given no consent > then no timed trail is kept', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$push).toBeUndefined();
    expect(update.$set.consent_granted).toBe(false);
  });

  it('given consent > then the full timed trail is kept, capped', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      consentGranted: true,
    });

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.consent_granted).toBe(true);
    expect(update.$push.trail.$each).toEqual([
      { at: NOW, step: 'link_opened' },
    ]);
    expect(update.$push.trail.$slice).toBeLessThan(0);
  });

  it('given a step reached for the first time > then the day tally counts it', async () => {
    const deps = models(null);
    await recordReferralVisitStep(deps, baseInput());

    const [filter, update] = deps.funnelModel.updateOne.mock.calls[0];
    expect(filter).toEqual({
      consent_granted: false,
      day: '2026-09-15',
      device: 'iphone',
      step: 'link_opened',
    });
    expect(update.$inc).toEqual({ count: 1 });
  });

  /*
   * The tally is the only thing that survives the ninety-day delete, so it has
   * to mean "people", not "requests". A friend who opens the same link five
   * times is one person who landed, not five.
   */
  it('given a step already reached > then the tally does not count them twice', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    await recordReferralVisitStep(deps, baseInput());

    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a new step on a visit that exists > then the tally counts that step', async () => {
    const deps = models({ steps_reached: ['link_opened'] });
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      step: 'consent_declined',
    });

    const [filter] = deps.funnelModel.updateOne.mock.calls[0];
    expect(filter.step).toBe('consent_declined');
  });

  /*
   * An old app build, or storage the browser refuses, means no view id. Losing
   * the person entirely would be worse than counting them, so they are counted
   * and simply cannot be threaded.
   */
  it('given no view id > then the day is still tallied and no visit is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, { ...baseInput(), viewId: null });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  it('given a step that is not in the vocabulary > then nothing at all is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, {
      ...baseInput(),
      step: 'made_up' as never,
    });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given no referral code > then nothing at all is written', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, { ...baseInput(), referralCode: '  ' });

    expect(deps.visitModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  /*
   * Same contract as the link-open beacon: the friend is mid-landing and
   * nothing they can see depends on this. A lost row is always cheaper than an
   * error in front of someone deciding whether to sign up.
   */
  it('given the database fails > then it never throws', async () => {
    const deps = withPort({
      funnelModel: {
        updateOne: jest.fn().mockRejectedValue(new Error('down')),
      },
      visitModel: {
        findOneAndUpdate: jest.fn().mockRejectedValue(new Error('down')),
      },
    });
    await expect(
      recordReferralVisitStep(deps, baseInput()),
    ).resolves.toBeUndefined();
  });

  /*
   * Every visitor's row expires. There is no shape of view id that opts out of
   * the ninety days — a signed-in member is never threaded here at all (see
   * `resolveReferralViewId`). The one record without an expiry is one that
   * sign-up already linked to an account, and this write never creates one.
   */
  it('given any visitor > then the row always carries an expiry', async () => {
    const deps = models();
    await recordReferralVisitStep(deps, baseInput());

    const [, update] = deps.visitModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set.expires_at).toBeInstanceOf(Date);
    expect(update.$unset).toBeUndefined();
  });
});

type Row = Record<string, unknown>;

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId) &&
    Object.keys(value).some((key) => key.startsWith('$'))
  );
}

function copyRow(row: Row): Row {
  const out: Row = { ...row };
  for (const [field, value] of Object.entries(out)) {
    if (Array.isArray(value)) out[field] = [...value];
  }
  return out;
}

/**
 * Just enough of Mongo's `findOneAndUpdate` to show what a beacon does to a
 * row that already exists, which a per-call `mockResolvedValue` cannot: the
 * bug this guards is about the row left behind, not the request sent.
 *
 * It models the unique (view_id, referral_code) index, an upsert that copies
 * the filter's equality fields into the new row, and the server's own retry of
 * a duplicate-key upsert, which Mongo (4.2+) performs only when the filter is
 * nothing but equality on the unique key's fields. Anything else throws, so a
 * changed query fails loudly instead of matching by chance.
 */
function fakeVisits(seed: Row[] = []) {
  const rows: Row[] = seed.map(copyRow);
  let competingInsert: Row | null = null;

  function matches(row: Row, filter: Record<string, unknown>): boolean {
    return Object.entries(filter).every(([field, condition]) => {
      if (!isOperatorObject(condition)) return row[field] === condition;
      const ops = Object.keys(condition);
      if (ops.length !== 1 || ops[0] !== '$exists') {
        throw new Error(`fake: unsupported filter on ${field}`);
      }
      return (row[field] !== undefined) === condition.$exists;
    });
  }

  function apply(
    row: Row,
    update: Record<string, unknown>,
    inserting: boolean,
  ): void {
    for (const [op, fields] of Object.entries(update)) {
      const entries = Object.entries(fields as Record<string, unknown>);
      if (op === '$set') {
        for (const [field, value] of entries) row[field] = value;
      } else if (op === '$setOnInsert') {
        if (inserting) for (const [field, value] of entries) row[field] = value;
      } else if (op === '$unset') {
        for (const [field] of entries) delete row[field];
      } else if (op === '$addToSet') {
        for (const [field, value] of entries) {
          const list = Array.isArray(row[field])
            ? (row[field] as unknown[])
            : [];
          if (!list.includes(value)) list.push(value);
          row[field] = list;
        }
      } else if (op === '$push') {
        for (const [field, spec] of entries) {
          const { $each, $slice } = spec as {
            $each: unknown[];
            $slice: number;
          };
          const list = [
            ...(Array.isArray(row[field]) ? (row[field] as unknown[]) : []),
            ...$each,
          ];
          row[field] = $slice < 0 ? list.slice($slice) : list;
        }
      } else {
        throw new Error(`fake: unsupported update operator ${op}`);
      }
    }
  }

  function equalityOnlyOnKey(filter: Record<string, unknown>): boolean {
    const fields = Object.keys(filter).sort();
    return (
      fields.join(',') === 'referral_code,view_id' &&
      fields.every((field) => !isOperatorObject(filter[field]))
    );
  }

  const findOneAndUpdate = jest.fn(
    async (
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
      options: { upsert?: boolean; returnDocument?: string } = {},
    ): Promise<Row | null> => {
      if (options.returnDocument !== 'before') {
        throw new Error('fake: only the pre-image is modelled');
      }
      const found = rows.find((row) => matches(row, filter));
      if (found) {
        const before = copyRow(found);
        apply(found, update, false);
        return before;
      }
      if (!options.upsert) return null;

      // Another request for the same visitor lands between our match and our
      // insert: the race the unique index exists to settle.
      if (competingInsert) {
        rows.push(copyRow(competingInsert));
        competingInsert = null;
      }

      const inserted: Row = {};
      for (const [field, condition] of Object.entries(filter)) {
        if (!isOperatorObject(condition)) inserted[field] = condition;
      }
      const clash = rows.find(
        (row) =>
          row.view_id === inserted.view_id &&
          row.referral_code === inserted.referral_code,
      );
      if (clash) {
        if (equalityOnlyOnKey(filter)) {
          const before = copyRow(clash);
          apply(clash, update, false);
          return before;
        }
        throw Object.assign(new Error('E11000 duplicate key error'), {
          code: 11000,
        });
      }
      apply(inserted, update, true);
      rows.push(inserted);
      return null;
    },
  );

  return {
    deps: withPort({
      funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
      visitModel: { findOneAndUpdate },
    }),
    rows,
    raceOnNextInsert(row: Row): void {
      competingInsert = row;
    },
  };
}

/*
 * The record a friend's visit becomes once they sign up. Conversion stamps the
 * account on it and removes the expiry (`referral-visit-conversion.ts`), and
 * from then on account deletion is the only thing that removes it.
 */
function linkedRow(memberId: Types.ObjectId): Row {
  return {
    consent_granted: false,
    converted_at: NOW,
    converted_user_id: memberId,
    device: 'iphone',
    first_seen_at: NOW,
    last_seen_at: NOW,
    link_shape: 'ref',
    referral_code: 'K7M2QX',
    steps_reached: ['link_opened', 'inviter_shown', 'signup_completed'],
    trail: [],
    view_id: VIEW_ID,
  };
}

function visitorRow(): Row {
  return {
    consent_granted: false,
    device: 'iphone',
    expires_at: new Date(NOW.getTime() + 90 * MS_DAY),
    first_seen_at: NOW,
    last_seen_at: NOW,
    link_shape: 'ref',
    referral_code: 'K7M2QX',
    steps_reached: ['link_opened'],
    trail: [],
    view_id: VIEW_ID,
  };
}

describe('recordReferralVisitStep on a record that already exists', () => {
  const LATER = new Date(NOW.getTime() + 30 * MS_DAY);

  /*
   * The member signs out and taps the same invite again on the same phone. The
   * same install resolves to the same view id, so the beacon reaches the record
   * that was linked to their account at sign-up. Writing an expiry back onto it
   * would let the TTL index delete a record that must be kept until the account
   * is deleted.
   */
  it('given a record linked to an account > when the same device opens that invite again > then it is given no expiry', async () => {
    const memberId = new Types.ObjectId();
    const fake = fakeVisits([linkedRow(memberId)]);

    await recordReferralVisitStep(fake.deps, { ...baseInput(), now: LATER });

    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0].expires_at).toBeUndefined();
    expect(fake.rows[0].converted_user_id).toBe(memberId);
  });

  it('given a record linked to an account > when a later step arrives > then it stays linked and unexpiring, and the step is recorded once', async () => {
    const memberId = new Types.ObjectId();
    const fake = fakeVisits([
      { ...linkedRow(memberId), consent_granted: true },
    ]);

    await recordReferralVisitStep(fake.deps, {
      ...baseInput(),
      consentGranted: true,
      now: LATER,
      step: 'consent_shown',
    });

    const [row] = fake.rows;
    expect(fake.rows).toHaveLength(1);
    expect(row.expires_at).toBeUndefined();
    expect(row.converted_user_id).toBe(memberId);
    expect(row.converted_at).toBe(NOW);
    expect(row.first_seen_at).toBe(NOW);
    expect(row.last_seen_at).toBe(LATER);
    expect(row.steps_reached).toEqual([
      'link_opened',
      'inviter_shown',
      'signup_completed',
      'consent_shown',
    ]);
    expect(row.trail).toEqual([{ at: LATER, step: 'consent_shown' }]);
    expect(fake.deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
    expect(fake.deps.funnelModel.updateOne.mock.calls[0][0].step).toBe(
      'consent_shown',
    );
  });

  it('given a record linked to an account > when a step it already holds arrives again > then the tally does not count it twice', async () => {
    const fake = fakeVisits([linkedRow(new Types.ObjectId())]);

    await recordReferralVisitStep(fake.deps, { ...baseInput(), now: LATER });

    expect(fake.rows[0].expires_at).toBeUndefined();
    expect(fake.deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });

  it('given a visitor record not linked to anyone > when they come back > then the ninety days roll forward from this click', async () => {
    const fake = fakeVisits([visitorRow()]);

    await recordReferralVisitStep(fake.deps, { ...baseInput(), now: LATER });

    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0].expires_at).toEqual(
      new Date(LATER.getTime() + 90 * MS_DAY),
    );
    expect(fake.rows[0].first_seen_at).toBe(NOW);
    expect(fake.rows[0].converted_user_id).toBeUndefined();
  });

  it('given no record yet > then one visitor record is created, with the ninety-day expiry', async () => {
    const fake = fakeVisits();

    await recordReferralVisitStep(fake.deps, baseInput());

    expect(fake.rows).toEqual([
      expect.objectContaining({
        expires_at: new Date(NOW.getTime() + 90 * MS_DAY),
        first_seen_at: NOW,
        link_shape: 'ref',
        referral_code: 'K7M2QX',
        steps_reached: ['link_opened'],
        view_id: VIEW_ID,
      }),
    ]);
    expect(fake.rows[0].converted_user_id).toBeUndefined();
    expect(fake.deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  /*
   * Two beacons from one friend can race for the first insert. The loser must
   * land on the winner's record, as it always has, rather than be dropped or
   * make a second one.
   */
  it('given another beacon for the same visitor creates the record first > then this one lands on that record', async () => {
    const fake = fakeVisits();
    fake.raceOnNextInsert(visitorRow());

    await recordReferralVisitStep(fake.deps, {
      ...baseInput(),
      now: LATER,
      step: 'consent_shown',
    });

    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0].steps_reached).toEqual([
      'link_opened',
      'consent_shown',
    ]);
    expect(fake.rows[0].expires_at).toEqual(
      new Date(LATER.getTime() + 90 * MS_DAY),
    );
    expect(fake.deps.funnelModel.updateOne).toHaveBeenCalledTimes(1);
  });

  /*
   * The retry is bounded. A record that keeps changing hands between writes
   * costs this one beacon, silently and uncounted, never a loop or an error in
   * front of the friend.
   */
  it('given the record changes hands between every write > then the beacon is dropped after one retry, uncounted and without throwing', async () => {
    const duplicate = Object.assign(new Error('E11000 duplicate key error'), {
      code: 11000,
    });
    const deps = withPort({
      funnelModel: { updateOne: jest.fn().mockResolvedValue({}) },
      visitModel: {
        findOneAndUpdate: jest
          .fn()
          .mockRejectedValueOnce(duplicate)
          .mockResolvedValueOnce(null)
          .mockRejectedValueOnce(duplicate),
      },
    });

    await expect(
      recordReferralVisitStep(deps, baseInput()),
    ).resolves.toBeUndefined();
    expect(deps.visitModel.findOneAndUpdate).toHaveBeenCalledTimes(3);
    expect(deps.funnelModel.updateOne).not.toHaveBeenCalled();
  });
});
