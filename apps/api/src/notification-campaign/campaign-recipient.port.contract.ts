import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';

import type {
  CampaignRecipientClaim,
  CampaignRecipientPort,
} from './campaign-recipient.port';

/**
 * The contract every `CampaignRecipientPort` adapter keeps (#6400 Part 17). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite. It pins
 * what the campaign outbox consumer and `NotificationCampaignService` did with
 * `campaign_recipients` before the move: the claim of a (campaign, member), at
 * most once, also under concurrent drains; the write that records what was sent
 * to a claimed member; and the index setup the claim depends on. Every id and
 * token here is synthetic.
 */
export interface CampaignRecipientContractHarness {
  port(): CampaignRecipientPort;
  /** Deletes every row, and builds the indexes again if a case dropped them. */
  reset(): Promise<void>;
  /** Every row as stored, read outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): CampaignRecipientPort;
  /** Drops every index but the primary key, outside the port. */
  dropIndexes(): Promise<void>;
  /** The collection's indexes (name, key and uniqueness), read outside the port. */
  indexes(): Promise<
    Array<{ name: string; key: Record<string, number>; unique?: boolean }>
  >;
}

const CLAIMED_AT = new Date(Date.UTC(2020, 0, 2, 3, 4, 5));
const LATER = new Date(Date.UTC(2020, 5, 6, 7, 8, 9));

const claim = (
  overrides: Partial<CampaignRecipientClaim> = {},
): CampaignRecipientClaim => ({
  campaignId: new Types.ObjectId(),
  userId: new Types.ObjectId(),
  sendToken: `send-${randomUUID()}`,
  claimedAt: CLAIMED_AT,
  ...overrides,
});

/** A row as the store holds it, without the store's own bookkeeping. */
const withoutStoreFields = (row: Record<string, unknown>) => {
  const { _id: _ignoredId, __v: _ignoredVersion, ...rest } = row;
  return rest;
};

export function describeCampaignRecipientPortContract(
  name: string,
  harness: () => CampaignRecipientContractHarness,
): void {
  describe(`CampaignRecipientPort contract: ${name}`, () => {
    let h: CampaignRecipientContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const rowsOf = async (campaignId: Types.ObjectId, userId: Types.ObjectId) =>
      (await h.stored()).filter(
        (r) =>
          String(r.campaign_id) === String(campaignId) &&
          String(r.user_id) === String(userId),
      );

    describe('ensureIndexes', () => {
      it('builds the unique (campaign, member) index the schema declares when it is missing, and resolves', async () => {
        await h.dropIndexes();
        expect((await h.indexes()).map((i) => i.name)).not.toContain(
          'uniq_campaign_recipient',
        );
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
        expect(await h.indexes()).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              name: 'uniq_campaign_recipient',
              key: { campaign_id: 1, user_id: 1 },
              unique: true,
            }),
          ]),
        );
      });

      it('can be called twice, resolves each time, and deletes no row', async () => {
        const first = claim();
        await h.port().claimMember(first);
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
        await expect(h.port().ensureIndexes()).resolves.toBeUndefined();
        expect((await h.indexes()).map((i) => i.name)).toContain(
          'uniq_campaign_recipient',
        );
        expect(await h.stored()).toHaveLength(1);
      });

      it('makes the claim a guard: once the index is built a second claim of the same (campaign, member) is held', async () => {
        await h.dropIndexes();
        await h.port().ensureIndexes();
        const first = claim();
        await expect(h.port().claimMember(first)).resolves.toBe('claimed');
        await expect(h.port().claimMember(first)).resolves.toBe('held');
        expect(await h.stored()).toHaveLength(1);
      });

      it('throws on a store failure', async () => {
        await expect(h.brokenPort().ensureIndexes()).rejects.toThrow();
      });
    });

    describe('claimMember: the row it stores', () => {
      it('stores one row with exactly the fields given, the caller claim time and not the store clock, and answers claimed', async () => {
        const input = claim();
        await expect(h.port().claimMember(input)).resolves.toBe('claimed');
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        const stored = withoutStoreFields(rows[0]);
        expect(Object.keys(stored).sort()).toEqual([
          'campaign_id',
          'claimed_at',
          'send_token',
          'user_id',
        ]);
        expect(String(stored.campaign_id)).toBe(String(input.campaignId));
        expect(String(stored.user_id)).toBe(String(input.userId));
        expect(stored.send_token).toBe(input.sendToken);
        expect(stored.claimed_at).toEqual(CLAIMED_AT);
      });

      it('stores no dispatch result with the claim', async () => {
        await h.port().claimMember(claim());
        const [row] = await h.stored();
        for (const absent of [
          'dispatch_status',
          'push_status',
          'email_error_kind',
        ]) {
          expect(row).not.toHaveProperty(absent);
        }
      });
    });

    describe('claimMember: a second claim', () => {
      it('answers held for the same (campaign, member) with the same send token, and leaves the row exactly as it was', async () => {
        const first = claim();
        await h.port().claimMember(first);
        const before = await h.stored();
        await expect(
          h.port().claimMember({ ...first, claimedAt: LATER }),
        ).resolves.toBe('held');
        expect(await h.stored()).toEqual(before);
      });

      it('answers held for the same (campaign, member) with another send token, and keeps the first token and claim time', async () => {
        const first = claim();
        await h.port().claimMember(first);
        const before = await h.stored();
        await expect(
          h.port().claimMember({
            ...first,
            sendToken: 'other-attempt',
            claimedAt: LATER,
          }),
        ).resolves.toBe('held');
        const after = await h.stored();
        expect(after).toEqual(before);
        expect(after[0].send_token).toBe(first.sendToken);
        expect(after[0].claimed_at).toEqual(CLAIMED_AT);
      });

      it('keeps a dispatch result already written, and does not clear it', async () => {
        const first = claim();
        await h.port().claimMember(first);
        await h.port().recordDispatch(first.campaignId, first.userId, {
          status: 'sent',
          pushStatus: 'sent',
        });
        const before = await h.stored();
        expect(before[0]).toMatchObject({
          dispatch_status: 'sent',
          push_status: 'sent',
        });
        await expect(
          h.port().claimMember({ ...first, sendToken: 'again' }),
        ).resolves.toBe('held');
        expect(await h.stored()).toEqual(before);
      });

      it('treats the same member in another campaign as a separate claim', async () => {
        const first = claim();
        await h.port().claimMember(first);
        await expect(
          h.port().claimMember({ ...first, campaignId: new Types.ObjectId() }),
        ).resolves.toBe('claimed');
        expect(await h.stored()).toHaveLength(2);
      });

      it('treats another member in the same campaign as a separate claim', async () => {
        const first = claim();
        await h.port().claimMember(first);
        await expect(
          h.port().claimMember({ ...first, userId: new Types.ObjectId() }),
        ).resolves.toBe('claimed');
        expect(await h.stored()).toHaveLength(2);
      });
    });

    describe('claimMember: concurrency', () => {
      it('twenty claims at once for one (campaign, member) end with one row, one answering claimed and nineteen held, and none failing, ten times over', async () => {
        for (let round = 0; round < 10; round += 1) {
          await h.reset();
          const input = claim();
          const answers = await Promise.all(
            Array.from({ length: 20 }, (_, i) =>
              h.port().claimMember({
                ...input,
                sendToken: `${input.sendToken}-${i}`,
              }),
            ),
          );
          expect(answers.filter((a) => a === 'claimed')).toHaveLength(1);
          expect(answers.filter((a) => a === 'held')).toHaveLength(19);
          expect(await rowsOf(input.campaignId, input.userId)).toHaveLength(1);
          expect(await h.stored()).toHaveLength(1);
        }
      });

      it('six drains that each claim the same fifty members of one campaign claim every member exactly once in total, five times over', async () => {
        for (let round = 0; round < 5; round += 1) {
          await h.reset();
          const campaignId = new Types.ObjectId();
          const members = Array.from(
            { length: 50 },
            () => new Types.ObjectId(),
          );
          const drain = async (drainNumber: number) => {
            // Half the drains walk the page backwards, so the drains meet.
            const order =
              drainNumber % 2 === 0 ? members : [...members].reverse();
            const won: string[] = [];
            for (const userId of order) {
              const answer = await h.port().claimMember({
                campaignId,
                userId,
                sendToken: `drain-${drainNumber}`,
                claimedAt: CLAIMED_AT,
              });
              if (answer === 'claimed') won.push(String(userId));
            }
            return won;
          };
          const winners = await Promise.all(
            Array.from({ length: 6 }, (_, n) => drain(n)),
          );
          const all = winners.flat();
          expect(all).toHaveLength(50);
          expect(new Set(all).size).toBe(50);
          expect([...new Set(all)].sort()).toEqual(members.map(String).sort());
          expect(await h.stored()).toHaveLength(50);
        }
      });
    });

    describe('claimMember: what is not a held claim', () => {
      it('throws for a row the store refuses as invalid, never answers held for it, and stores nothing', async () => {
        for (const refused of [
          claim({ sendToken: undefined as never }),
          claim({ campaignId: undefined as never }),
          claim({ userId: undefined as never }),
        ]) {
          const outcome = await h
            .port()
            .claimMember(refused)
            .then(
              (answer) => ({ answer }),
              (error: unknown) => ({ error }),
            );
          expect(outcome).toHaveProperty('error');
          expect(outcome).not.toHaveProperty('answer');
        }
        expect(await h.stored()).toEqual([]);
      });

      it('a store failure throws and is never answered as held or claimed', async () => {
        const outcome = await h
          .brokenPort()
          .claimMember(claim())
          .then(
            (answer) => ({ answer }),
            (error: unknown) => ({ error }),
          );
        expect(outcome).toHaveProperty('error');
        expect(outcome).not.toHaveProperty('answer');
      });

      it('without the unique index two claims of one (campaign, member) both answer claimed: the guard is the index, which ensureIndexes must have built first', async () => {
        await h.dropIndexes();
        const input = claim();
        await expect(h.port().claimMember(input)).resolves.toBe('claimed');
        await expect(h.port().claimMember(input)).resolves.toBe('claimed');
        expect(await rowsOf(input.campaignId, input.userId)).toHaveLength(2);
        // The next case's reset() builds the index again.
      });
    });

    describe('recordDispatch', () => {
      const claimed = async () => {
        const input = claim();
        await h.port().claimMember(input);
        return input;
      };

      it('sets dispatch_status and answers applied, with no push_status or email_error_kind when none is given', async () => {
        const input = await claimed();
        await expect(
          h
            .port()
            .recordDispatch(input.campaignId, input.userId, { status: 'sent' }),
        ).resolves.toBe('applied');
        const [row] = await h.stored();
        expect(row.dispatch_status).toBe('sent');
        expect(row).not.toHaveProperty('push_status');
        expect(row).not.toHaveProperty('email_error_kind');
      });

      it('sets push_status when given, and email_error_kind when given', async () => {
        const input = await claimed();
        await h.port().recordDispatch(input.campaignId, input.userId, {
          status: 'skipped',
          pushStatus: 'skipped_daily_cap',
          emailErrorKind: 'rate_limited',
        });
        const [row] = await h.stored();
        expect(row).toMatchObject({
          dispatch_status: 'skipped',
          push_status: 'skipped_daily_cap',
          email_error_kind: 'rate_limited',
        });
      });

      it('does not store an empty push_status or email_error_kind', async () => {
        const input = await claimed();
        await h.port().recordDispatch(input.campaignId, input.userId, {
          status: 'sent',
          pushStatus: '',
          emailErrorKind: '' as never,
        });
        const [row] = await h.stored();
        expect(row.dispatch_status).toBe('sent');
        expect(row).not.toHaveProperty('push_status');
        expect(row).not.toHaveProperty('email_error_kind');
      });

      it('leaves an earlier push_status and email_error_kind when none is given, and changes dispatch_status', async () => {
        const input = await claimed();
        await h.port().recordDispatch(input.campaignId, input.userId, {
          status: 'skipped',
          pushStatus: 'failed',
          emailErrorKind: 'network',
        });
        await h
          .port()
          .recordDispatch(input.campaignId, input.userId, { status: 'sent' });
        const [row] = await h.stored();
        expect(row).toMatchObject({
          dispatch_status: 'sent',
          push_status: 'failed',
          email_error_kind: 'network',
        });
      });

      it('changes nothing else on the row: the campaign, member, send token and claim time stay', async () => {
        const input = await claimed();
        const [before] = await h.stored();
        await h.port().recordDispatch(input.campaignId, input.userId, {
          status: 'sent',
          pushStatus: 'sent',
        });
        const [after] = await h.stored();
        const { dispatch_status, push_status, ...kept } =
          withoutStoreFields(after);
        expect(dispatch_status).toBe('sent');
        expect(push_status).toBe('sent');
        expect(kept).toEqual(withoutStoreFields(before));
      });

      it('touches only the row of that (campaign, member), whichever of the rows it is', async () => {
        const campaignA = new Types.ObjectId();
        const campaignB = new Types.ObjectId();
        const one = new Types.ObjectId();
        const two = new Types.ObjectId();
        const pairs = [
          [campaignA, one],
          [campaignA, two],
          [campaignB, one],
          [campaignB, two],
        ];
        // Each pair in turn, so the last row stored is a target too.
        for (const [campaignId, userId] of [...pairs].reverse()) {
          await h.reset();
          for (const [c, u] of pairs) {
            await h.port().claimMember(claim({ campaignId: c, userId: u }));
          }
          const before = await h.stored();
          await expect(
            h.port().recordDispatch(campaignId, userId, { status: 'sent' }),
          ).resolves.toBe('applied');
          const after = await h.stored();
          const changed = after.filter(
            (row, i) => JSON.stringify(row) !== JSON.stringify(before[i]),
          );
          expect(changed).toHaveLength(1);
          expect(String(changed[0].campaign_id)).toBe(String(campaignId));
          expect(String(changed[0].user_id)).toBe(String(userId));
          expect(changed[0].dispatch_status).toBe('sent');
        }
      });

      it('answers lost for a (campaign, member) with no row, and creates nothing', async () => {
        const other = await claimed();
        const before = await h.stored();
        await expect(
          h.port().recordDispatch(other.campaignId, new Types.ObjectId(), {
            status: 'sent',
          }),
        ).resolves.toBe('lost');
        await expect(
          h.port().recordDispatch(new Types.ObjectId(), other.userId, {
            status: 'sent',
          }),
        ).resolves.toBe('lost');
        expect(await h.stored()).toEqual(before);
      });

      it('creates no row in an empty collection', async () => {
        await expect(
          h.port().recordDispatch(new Types.ObjectId(), new Types.ObjectId(), {
            status: 'sent',
            pushStatus: 'sent',
          }),
        ).resolves.toBe('lost');
        expect(await h.stored()).toEqual([]);
      });

      it.each([
        ['an undefined campaign id', undefined, 'campaign'],
        ['a null campaign id', null, 'campaign'],
        ['an undefined member id', undefined, 'member'],
        ['a null member id', null, 'member'],
      ])('%s changes no row', async (_label, missing, which) => {
        const input = await claimed();
        await h.port().claimMember(claim({ campaignId: input.campaignId }));
        const before = await h.stored();
        const outcome = await h
          .port()
          .recordDispatch(
            which === 'campaign' ? (missing as never) : input.campaignId,
            which === 'member' ? (missing as never) : input.userId,
            { status: 'sent', pushStatus: 'sent' },
          )
          .then(
            (answer) => ({ answer }),
            (error: unknown) => ({ error }),
          );
        expect(outcome).not.toEqual({ answer: 'applied' });
        expect(await h.stored()).toEqual(before);
      });

      it('a store failure throws and is never answered as lost or applied', async () => {
        const outcome = await h
          .brokenPort()
          .recordDispatch(new Types.ObjectId(), new Types.ObjectId(), {
            status: 'sent',
          })
          .then(
            (answer) => ({ answer }),
            (error: unknown) => ({ error }),
          );
        expect(outcome).toHaveProperty('error');
        expect(outcome).not.toHaveProperty('answer');
      });
    });
  });
}
