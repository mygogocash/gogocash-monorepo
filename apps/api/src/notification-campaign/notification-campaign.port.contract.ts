import { randomUUID } from 'node:crypto';

import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationCampaignPort } from './notification-campaign.port';

/**
 * The contract every `NotificationCampaignPort` adapter keeps (#6400 Parts 7,
 * 9, 19, 21, 22 and 23). The MongoDB adapter runs it now; a later adapter runs
 * the same suite. Part 19 adds what `CampaignOutboxConsumerService` did on the
 * campaign: the send-state read, the dispatched-count add and the
 * compare-and-set that marks the campaign sent. Every token here is synthetic.
 */
export interface NotificationCampaignContractHarness {
  port(): NotificationCampaignPort;
  /** Empties the rows. The storage stays. */
  reset(): Promise<void>;
  /** Writes one campaign exactly as given (any fields), outside the port. */
  store(
    campaign: Record<string, unknown> & { _id: Types.ObjectId },
  ): Promise<void>;
  /** One campaign as stored, read outside the port. `null` when there is none. */
  stored(id: Types.ObjectId): Promise<Record<string, unknown> | null>;
  /**
   * The operator's cancel, outside the port: sets `status: 'cancelled'` on
   * the campaign only while it is `sending`. Answers whether it matched.
   */
  cancel(id: Types.ObjectId): Promise<boolean>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): NotificationCampaignPort;
  /**
   * What the service did before Part 21, outside the port: the model's own
   * `create` of these fields (the `_id` among them), answered through the
   * document's `toObject()`. Stores the row.
   */
  referenceCreate(
    fields: Record<string, unknown> & { _id: Types.ObjectId },
  ): Promise<Record<string, unknown>>;
  /** Drops every index but `_id`, outside the port. */
  dropIndexes(): Promise<void>;
  /** The names of the indexes the campaign schema declares, `_id_` apart. */
  declaredIndexNames(): string[];
  /** The names of the indexes the store holds now, read outside the port. */
  indexNames(): Promise<string[]>;
}

const sortedByKey = <T extends { _id: Types.ObjectId }>(rows: T[]): T[] =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

export function describeNotificationCampaignPortContract(
  name: string,
  harness: () => NotificationCampaignContractHarness,
): void {
  describe(`NotificationCampaignPort contract: ${name}`, () => {
    let h: NotificationCampaignContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists nothing for no ids, and for ids with no campaign', async () => {
      await h.store({ _id: new Types.ObjectId(), category: 'service' });
      await expect(h.port().listCopyByIds([])).resolves.toEqual([]);
      await expect(
        h.port().listCopyByIds([new Types.ObjectId()]),
      ).resolves.toEqual([]);
    });

    it('lists only the asked campaigns as plain { _id, category, copy }, with no operator field', async () => {
      const [a, b, c] = [1, 2, 3].map(
        (n) => new Types.ObjectId(`65f00000000000000000000${n}`),
      );
      const copy = {
        en: { title: 'New shops', body: 'Look.', cta_label: 'Go' },
      };
      await h.store({
        _id: a,
        name: 'internal',
        category: 'service',
        copy,
        status: 'sent',
        approved_by: 'admin-2',
        retract_reason: 'staff note',
      });
      await h.store({
        _id: b,
        category: 'promotional',
        copy: { en: { title: 'B', body: 'b' } },
      });
      await h.store({ _id: c, category: 'service', copy });

      const rows = await h.port().listCopyByIds([a, b, new Types.ObjectId()]);

      expectPlainRow(rows);
      expect(sortedByKey(rows)).toEqual([
        { _id: a, category: 'service', copy },
        {
          _id: b,
          category: 'promotional',
          copy: { en: { title: 'B', body: 'b' } },
        },
      ]);
    });

    it('leaves out a field the stored campaign lacks, as the old read did', async () => {
      const id = new Types.ObjectId();
      await h.store({ _id: id, name: 'legacy' });
      await expect(h.port().listCopyByIds([id])).resolves.toEqual([
        { _id: id },
      ]);
    });

    describe('the member feed view (#6400 Part 9)', () => {
      it('lists nothing for no ids, and for ids with no campaign', async () => {
        await h.store({ _id: new Types.ObjectId(), status: 'sent' });
        await expect(h.port().listMemberViewByIds([])).resolves.toEqual([]);
        await expect(
          h.port().listMemberViewByIds([new Types.ObjectId()]),
        ).resolves.toEqual([]);
      });

      it('lists only the asked campaigns as plain rows of the member fields, with no operator field', async () => {
        const [a, b, c] = [1, 2, 3].map(
          (n) => new Types.ObjectId(`65f10000000000000000000${n}`),
        );
        const copy = {
          en: { title: 'New shops', body: 'Look.', cta_label: 'Go' },
        };
        const expires = new Date('2026-12-01T00:00:00Z');
        const retracted = new Date('2026-11-10T00:00:00Z');
        await h.store({
          _id: a,
          name: 'internal',
          status: 'sent',
          channels: ['inbox', 'push'],
          category: 'promotional',
          copy,
          path: '/wallet',
          expires_at: expires,
          retracted_at: retracted,
          approved_by: 'admin-2',
          retract_reason: 'staff note',
          audience: { kind: 'all' },
        });
        await h.store({ _id: b, status: 'cancelled' });
        await h.store({ _id: c, status: 'sent', channels: ['inbox'] });

        const rows = await h
          .port()
          .listMemberViewByIds([a, b, new Types.ObjectId()]);

        expectPlainRow(rows);
        expect(sortedByKey(rows)).toEqual([
          {
            _id: a,
            status: 'sent',
            channels: ['inbox', 'push'],
            category: 'promotional',
            copy,
            path: '/wallet',
            expires_at: expires,
            retracted_at: retracted,
          },
          { _id: b, status: 'cancelled' },
        ]);
      });

      it('throws on a database failure, never an empty answer', async () => {
        await expect(
          h.brokenPort().listMemberViewByIds([new Types.ObjectId()]),
        ).rejects.toThrow();
      });
    });

    describe('the send state (#6400 Part 19)', () => {
      const at = new Date('2026-11-16T09:00:00.000Z');
      /** A stored campaign with EVERY field of the schema, operator fields too. */
      const everyField = (
        id: Types.ObjectId,
      ): Record<string, unknown> & { _id: Types.ObjectId } => ({
        _id: id,
        name: 'internal name',
        market: 'TH',
        status: 'sending',
        copy: { en: { title: 'T', body: 'B', cta_label: 'Go' } },
        audience: { markets: ['TH'], membership_tiers: ['gold'] },
        channels: ['push', 'inbox'],
        path: '/wallet',
        scheduled_at: at,
        scheduled_recipient_count: 5,
        schedule_actual_recipient_count: 6,
        schedule_review_reason: 'audience_drift',
        schedule_lease_token: 'lease-token',
        schedule_lease_expires_at: at,
        schedule_attempts: 2,
        send_token: 'send-token-1',
        send_started_at: at,
        sent_at: at,
        cancelled_at: at,
        recipient_count: 100,
        dispatched_count: 40,
        sent_by: 'admin-1',
        category: 'promotional',
        expires_at: at,
        retracted_at: at,
        retracted_by: 'admin-3',
        retract_reason: 'staff note',
        created_by: 'admin-1',
        updated_by: 'admin-2',
        approved_by: 'admin-2',
        approved_at: at,
        approved_content_hash: 'hash',
        send_back: { note: 'redo', by: 'admin-2', at },
        approval_required: true,
        audience_audit: { counted: 100 },
        createdAt: at,
        updatedAt: at,
        __v: 0,
      });
      const SEND_STATE_KEYS = [
        '_id',
        'audience',
        'category',
        'channels',
        'copy',
        'expires_at',
        'market',
        'path',
        'send_token',
        'status',
      ];

      describe('readSendState', () => {
        it('answers exactly the nine fields and the _id, plain, with no operator field though the stored row has every field of the schema', async () => {
          const id = new Types.ObjectId();
          const other = new Types.ObjectId();
          await h.store(everyField(id));
          await h.store({ ...everyField(other), send_token: 'other-token' });

          const row = await h.port().readSendState(id);

          expectPlainRow(row);
          expect(Object.keys(row ?? {}).sort()).toEqual(SEND_STATE_KEYS);
          expect(row).toEqual({
            _id: id,
            status: 'sending',
            send_token: 'send-token-1',
            market: 'TH',
            copy: { en: { title: 'T', body: 'B', cta_label: 'Go' } },
            audience: { markets: ['TH'], membership_tiers: ['gold'] },
            channels: ['push', 'inbox'],
            path: '/wallet',
            category: 'promotional',
            expires_at: at,
          });
        });

        it('leaves out a field the stored campaign lacks, and answers the row for a legacy campaign with only its _id', async () => {
          const id = new Types.ObjectId();
          const legacy = new Types.ObjectId();
          await h.store({
            _id: id,
            name: 'sparse',
            market: 'VN',
            status: 'sending',
            send_token: 'tok',
          });
          await h.store({ _id: legacy, name: 'bare' });

          const row = await h.port().readSendState(id);
          expectPlainRow(row);
          expect(row).toEqual({
            _id: id,
            market: 'VN',
            status: 'sending',
            send_token: 'tok',
          });
          expect(row).not.toHaveProperty('channels');
          expect(row).not.toHaveProperty('expires_at');
          await expect(h.port().readSendState(legacy)).resolves.toEqual({
            _id: legacy,
          });
        });

        it('answers null for an id with no campaign', async () => {
          await h.store(everyField(new Types.ObjectId()));
          await expect(
            h.port().readSendState(new Types.ObjectId()),
          ).resolves.toBeNull();
        });

        it.each([[undefined], [null]])(
          'never answers another campaign for a missing id (%s): null, or a throw',
          async (missing) => {
            await h.store(everyField(new Types.ObjectId()));
            await h.store(everyField(new Types.ObjectId()));

            const answer = await h
              .port()
              .readSendState(missing as unknown as Types.ObjectId)
              .then(
                (row) => ({ row }),
                () => ({ row: null }),
              );

            expect(answer.row).toBeNull();
          },
        );

        it('throws on a database failure, never null', async () => {
          await expect(
            h.brokenPort().readSendState(new Types.ObjectId()),
          ).rejects.toThrow();
        });
      });

      describe('addDispatched', () => {
        it('adds exactly the count, from no counter and from a number, to that campaign only', async () => {
          const absent = new Types.ObjectId();
          const counted = new Types.ObjectId();
          const bystander = new Types.ObjectId();
          await h.store({ _id: absent, status: 'sending' });
          await h.store({
            _id: counted,
            status: 'sending',
            dispatched_count: 40,
          });
          await h.store({
            _id: bystander,
            status: 'sending',
            dispatched_count: 7,
          });

          await expect(
            h.port().addDispatched(absent, 25),
          ).resolves.toBeUndefined();
          await h.port().addDispatched(counted, 3);
          await h.port().addDispatched(counted, 200);

          expect((await h.stored(absent))?.dispatched_count).toBe(25);
          expect((await h.stored(counted))?.dispatched_count).toBe(243);
          expect((await h.stored(bystander))?.dispatched_count).toBe(7);
          expect(await h.stored(bystander)).not.toHaveProperty('updatedAt');
        });

        it('counts every one of 10 adds of 3 at once, over many rounds', async () => {
          for (let round = 0; round < 12; round += 1) {
            const id = new Types.ObjectId();
            await h.store({ _id: id, status: 'sending', dispatched_count: 0 });
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const running = Array.from({ length: 10 }, async () => {
              await gate;
              await h.port().addDispatched(id, 3);
            });
            release();
            await Promise.all(running);
            expect((await h.stored(id))?.dispatched_count).toBe(30);
          }
        });

        it('changes nothing for an unknown id and creates no campaign', async () => {
          const id = new Types.ObjectId();
          await h.store({ _id: id, status: 'sending', dispatched_count: 1 });
          const before = await h.stored(id);

          await h.port().addDispatched(new Types.ObjectId(), 5);

          expect(await h.stored(id)).toEqual(before);
          const ghost = new Types.ObjectId();
          await h.port().addDispatched(ghost, 5);
          expect(await h.stored(ghost)).toBeNull();
        });

        it('changes nothing for a missing id, whichever way the store answers', async () => {
          const id = new Types.ObjectId();
          await h.store({ _id: id, status: 'sending', dispatched_count: 1 });
          const before = await h.stored(id);

          for (const missing of [undefined, null]) {
            await h
              .port()
              .addDispatched(missing as unknown as Types.ObjectId, 5)
              .catch(() => undefined);
          }

          expect(await h.stored(id)).toEqual(before);
        });

        it('writes no other field: only the counter and the updatedAt stamp the schema maintains', async () => {
          const id = new Types.ObjectId();
          await h.store(everyField(id));
          const before = (await h.stored(id)) as Record<string, unknown>;

          await h.port().addDispatched(id, 9);

          const after = (await h.stored(id)) as Record<string, unknown>;
          const { dispatched_count: nowCount, updatedAt, ...rest } = after;
          const {
            dispatched_count: wasCount,
            updatedAt: wasUpdatedAt,
            ...restBefore
          } = before;
          expect(wasCount).toBe(40);
          expect(nowCount).toBe(49);
          // `updatedAt` is the one timestamp that moves: the model stamps it on
          // every update. `createdAt` is in `rest` and so must be unchanged.
          expect(rest).toEqual(restBefore);
          expect(wasUpdatedAt).toEqual(at);
          expect(updatedAt).toBeInstanceOf(Date);
          expect((updatedAt as Date).getTime()).toBeGreaterThan(at.getTime());
        });

        it('throws on a database failure', async () => {
          await expect(
            h.brokenPort().addDispatched(new Types.ObjectId(), 1),
          ).rejects.toThrow();
        });
      });

      describe('finishSending', () => {
        it('applies when the campaign is sending under that token: sets sent and the caller time, answers applied, writes nothing else', async () => {
          const id = new Types.ObjectId();
          const bystander = new Types.ObjectId();
          await h.store({ ...everyField(id), sent_at: null });
          await h.store({
            ...everyField(bystander),
            send_token: 'send-token-1',
          });
          const before = (await h.stored(id)) as Record<string, unknown>;
          const bystanderBefore = await h.stored(bystander);
          const finishedAt = new Date('2031-05-06T07:08:09.123Z');

          await expect(
            h.port().finishSending(id, 'send-token-1', finishedAt),
          ).resolves.toBe('applied');

          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.status).toBe('sent');
          expect(after.sent_at).toEqual(finishedAt);
          const { status, sent_at, updatedAt, ...rest } = after;
          const {
            status: wasStatus,
            sent_at: wasSentAt,
            updatedAt: wasUpdatedAt,
            ...restBefore
          } = before;
          expect([status, wasStatus, sent_at, wasSentAt]).toEqual([
            'sent',
            'sending',
            finishedAt,
            null,
          ]);
          expect(rest).toEqual(restBefore);
          expect(updatedAt).toBeInstanceOf(Date);
          expect(wasUpdatedAt).toEqual(at);
          expect(await h.stored(bystander)).toEqual(bystanderBefore);
        });

        it('loses with another token, changing nothing', async () => {
          const id = new Types.ObjectId();
          await h.store({ ...everyField(id), send_token: 'attempt-2' });
          const before = await h.stored(id);

          await expect(
            h.port().finishSending(id, 'attempt-1', new Date()),
          ).resolves.toBe('lost');

          expect(await h.stored(id)).toEqual(before);
        });

        it.each([
          ['cancelled'],
          ['draft'],
          ['scheduled'],
          ['sent'],
          ['quarantined'],
          [''],
        ])(
          'loses when the status is %j though the token matches, changing nothing',
          async (status) => {
            const id = new Types.ObjectId();
            await h.store({ ...everyField(id), status });
            const before = await h.stored(id);

            await expect(
              h.port().finishSending(id, 'send-token-1', new Date()),
            ).resolves.toBe('lost');

            expect(await h.stored(id)).toEqual(before);
          },
        );

        it('loses for a campaign with no status or no send token, an empty token included, and for an unknown id', async () => {
          const noToken = new Types.ObjectId();
          const noStatus = new Types.ObjectId();
          await h.store({ _id: noToken, status: 'sending' });
          await h.store({ _id: noStatus, send_token: 'tok' });
          const before = [await h.stored(noToken), await h.stored(noStatus)];

          for (const token of ['', 'tok']) {
            await expect(
              h.port().finishSending(noToken, token, new Date()),
            ).resolves.toBe('lost');
          }
          await expect(
            h.port().finishSending(noStatus, 'tok', new Date()),
          ).resolves.toBe('lost');
          await expect(
            h.port().finishSending(new Types.ObjectId(), 'tok', new Date()),
          ).resolves.toBe('lost');

          expect([await h.stored(noToken), await h.stored(noStatus)]).toEqual(
            before,
          );
        });

        it('applies once: a second finish of a sent campaign loses and keeps the first time', async () => {
          const id = new Types.ObjectId();
          await h.store({ ...everyField(id), sent_at: null });
          const first = new Date('2031-01-01T00:00:00.000Z');

          await expect(
            h.port().finishSending(id, 'send-token-1', first),
          ).resolves.toBe('applied');
          await expect(
            h.port().finishSending(id, 'send-token-1', new Date('2032-01-01')),
          ).resolves.toBe('lost');

          expect((await h.stored(id))?.sent_at).toEqual(first);
        });

        it('lets exactly one of two finishes at once apply, over many rounds, and keeps the time of the one that did', async () => {
          for (let round = 0; round < 12; round += 1) {
            const id = new Types.ObjectId();
            await h.store({ ...everyField(id), sent_at: null });
            const times = [
              new Date('2031-01-01T00:00:00.000Z'),
              new Date('2032-01-01T00:00:00.000Z'),
            ];
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const running = times.map(async (time) => {
              await gate;
              return h.port().finishSending(id, 'send-token-1', time);
            });
            release();
            const answers = await Promise.all(running);

            expect([...answers].sort()).toEqual(['applied', 'lost']);
            const winner = times[answers.indexOf('applied')];
            expect((await h.stored(id))?.sent_at).toEqual(winner);
            expect((await h.stored(id))?.status).toBe('sent');
          }
        });

        it('leaves a campaign cancelled when the cancel landed first', async () => {
          const id = new Types.ObjectId();
          await h.store({ ...everyField(id), sent_at: null });

          await expect(h.cancel(id)).resolves.toBe(true);
          await expect(
            h.port().finishSending(id, 'send-token-1', new Date()),
          ).resolves.toBe('lost');

          const row = await h.stored(id);
          expect(row?.status).toBe('cancelled');
          expect(row?.sent_at).toBeNull();
        });

        it('lets only one of a cancel and a finish at once win, over many rounds, and the campaign ends in the winner state', async () => {
          let finishWon = 0;
          let cancelWon = 0;
          for (let round = 0; round < 20; round += 1) {
            const id = new Types.ObjectId();
            await h.store({ ...everyField(id), sent_at: null });
            let release!: () => void;
            const gate = new Promise<void>((resolve) => {
              release = resolve;
            });
            const finish = (async () => {
              await gate;
              return h.port().finishSending(id, 'send-token-1', new Date());
            })();
            const cancel = (async () => {
              await gate;
              return h.cancel(id);
            })();
            release();
            const [finished, cancelled] = await Promise.all([finish, cancel]);

            expect(finished === 'applied').not.toBe(cancelled);
            const row = await h.stored(id);
            if (finished === 'applied') {
              finishWon += 1;
              expect(row?.status).toBe('sent');
              expect(row?.sent_at).toBeInstanceOf(Date);
            } else {
              cancelWon += 1;
              expect(row?.status).toBe('cancelled');
              expect(row?.sent_at).toBeNull();
            }
          }
          expect(finishWon + cancelWon).toBe(20);
        });

        it('throws on a database failure, never answers lost', async () => {
          await expect(
            h
              .brokenPort()
              .finishSending(new Types.ObjectId(), randomUUID(), at),
          ).rejects.toThrow();
        });
      });
    });

    describe('the admin service reads, creation and index build (#6400 Part 21)', () => {
      const at = (iso: string) => new Date(iso);
      const written = (
        id: Types.ObjectId,
        market: string,
        created: string,
      ) => ({
        _id: id,
        name: `campaign ${String(id)}`,
        market,
        status: 'draft',
        copy: { en: { title: 'T', body: 'B' } },
        audience: { markets: [market] },
        createdAt: at(created),
        updatedAt: at(created),
      });

      describe('listNewestInMarket', () => {
        it('answers only the market, newest first by createdAt, as plain rows with every stored field', async () => {
          const [old, mid, newest, other] = [1, 2, 3, 4].map(
            (n) => new Types.ObjectId(`65f20000000000000000000${n}`),
          );
          await h.store(written(old, 'TH', '2026-01-01T00:00:00Z'));
          await h.store(written(newest, 'TH', '2026-03-01T00:00:00Z'));
          await h.store(written(mid, 'TH', '2026-02-01T00:00:00Z'));
          await h.store(written(other, 'VN', '2026-04-01T00:00:00Z'));

          const rows = await h.port().listNewestInMarket('TH', 10);

          expectPlainRow(rows);
          expect(rows.map((row) => row._id)).toEqual([newest, mid, old]);
          expect(rows[0]).toEqual(
            written(newest, 'TH', '2026-03-01T00:00:00Z'),
          );
        });

        it('answers at most the limit, keeping the newest', async () => {
          const ids = [1, 2, 3].map(
            (n) => new Types.ObjectId(`65f30000000000000000000${n}`),
          );
          for (const [index, id] of ids.entries()) {
            await h.store(written(id, 'TH', `2026-0${index + 1}-01T00:00:00Z`));
          }

          const rows = await h.port().listNewestInMarket('TH', 2);

          expect(rows.map((row) => row._id)).toEqual([ids[2], ids[1]]);
        });

        it('answers [] for a market with no campaign', async () => {
          await h.store(
            written(new Types.ObjectId(), 'VN', '2026-01-01T00:00:00Z'),
          );
          await expect(h.port().listNewestInMarket('TH', 200)).resolves.toEqual(
            [],
          );
        });

        it('throws on a database failure, never answers []', async () => {
          await expect(
            h.brokenPort().listNewestInMarket('TH', 200),
          ).rejects.toThrow();
        });
      });

      describe('createCampaign', () => {
        const fields = (overrides: Record<string, unknown> = {}) => ({
          name: 'Songkran',
          market: 'TH',
          status: 'draft',
          copy: { en: { title: 'EN', body: 'EN body' } },
          audience: { markets: ['TH'] },
          channels: ['push'],
          approval_required: true,
          scheduled_at: null,
          ...overrides,
        });

        it('stores what was given and answers the stored row as a plain object with its id and stamps', async () => {
          const row = await h
            .port()
            .createCampaign(fields({ path: '/wallet' }));

          expectPlainRow(row);
          expect(row._id).toBeInstanceOf(Types.ObjectId);
          expect(row.createdAt).toBeInstanceOf(Date);
          expect(row.updatedAt).toBeInstanceOf(Date);
          expect(await h.stored(row._id)).toMatchObject({
            name: 'Songkran',
            market: 'TH',
            status: 'draft',
            copy: { en: { title: 'EN', body: 'EN body' } },
            audience: { markets: ['TH'] },
            channels: ['push'],
            path: '/wallet',
            approval_required: true,
            scheduled_at: null,
          });
        });

        it.each([
          [
            'every optional field absent and empty nested objects',
            { copy: {}, audience: {}, channels: undefined },
          ],
          [
            'every optional field present',
            {
              path: '/wallet',
              category: 'promotional',
              expires_at: new Date('2027-01-01T00:00:00Z'),
              created_by: 'admin-1',
              updated_by: 'admin-1',
              scheduled_recipient_count: 3,
              scheduled_at: new Date('2026-12-01T00:00:00Z'),
              status: 'scheduled',
            },
          ],
          ['the plain case', {}],
        ])(
          'answers the row the model own create and toObject() gave, key for key (%s)',
          async (_label, overrides) => {
            const input = fields(overrides);
            const row = await h.port().createCampaign(input as never);
            await h.reset();
            const reference = await h.referenceCreate({
              ...input,
              _id: row._id,
            });

            expect(Object.keys(row).sort()).toEqual(
              Object.keys(reference).sort(),
            );
            const { createdAt, updatedAt, ...rest } = row;
            const {
              createdAt: refCreatedAt,
              updatedAt: refUpdatedAt,
              ...refRest
            } = reference;
            expect(rest).toEqual(refRest);
            expect(createdAt).toBeInstanceOf(Date);
            expect(updatedAt).toBeInstanceOf(Date);
            expect(refCreatedAt).toBeInstanceOf(Date);
            expect(refUpdatedAt).toBeInstanceOf(Date);
          },
        );

        it('leaves out an empty nested object, as toObject() does, rather than keeping it', async () => {
          const row = await h
            .port()
            .createCampaign(fields({ copy: {}, audience: {} }));
          const reference = await h.referenceCreate({
            ...fields({ copy: {}, audience: {} }),
            _id: new Types.ObjectId(),
          });
          expect('copy' in row).toBe('copy' in reference);
          expect('audience' in row).toBe('audience' in reference);
        });

        it('throws the validation error for a document the schema refuses, and stores nothing', async () => {
          for (const bad of [
            { status: 'not-a-status' },
            { name: '' },
            { channels: ['carrier-pigeon'] },
          ]) {
            await expect(
              h.port().createCampaign(fields(bad) as never),
            ).rejects.toMatchObject({ name: 'ValidationError' });
          }
          await expect(h.port().listNewestInMarket('TH', 10)).resolves.toEqual(
            [],
          );
        });

        it('throws on a database failure', async () => {
          await expect(
            h.brokenPort().createCampaign(fields() as never),
          ).rejects.toThrow();
        });
      });

      describe('findInMarket', () => {
        it('answers the plain row with every stored field for its own market', async () => {
          const id = new Types.ObjectId();
          const row = written(id, 'TH', '2026-01-01T00:00:00Z');
          await h.store({ ...row, path: '/wallet', approved_by: 'admin-2' });

          const found = await h.port().findInMarket(id, 'TH');

          expectPlainRow(found);
          expect(found).toEqual({
            ...row,
            path: '/wallet',
            approved_by: 'admin-2',
          });
        });

        it('answers null for another market campaign and for an unknown id', async () => {
          const id = new Types.ObjectId();
          await h.store(written(id, 'VN', '2026-01-01T00:00:00Z'));

          await expect(h.port().findInMarket(id, 'TH')).resolves.toBeNull();
          await expect(
            h.port().findInMarket(new Types.ObjectId(), 'VN'),
          ).resolves.toBeNull();
        });

        it('throws on a database failure, never answers null', async () => {
          await expect(
            h.brokenPort().findInMarket(new Types.ObjectId(), 'TH'),
          ).rejects.toThrow();
        });
      });

      describe('ensureIndexes', () => {
        it('builds the declared indexes, and can be called twice', async () => {
          await h.dropIndexes();
          expect(await h.indexNames()).toEqual(['_id_']);

          await h.port().ensureIndexes();
          await h.port().ensureIndexes();

          expect((await h.indexNames()).sort()).toEqual(
            ['_id_', ...h.declaredIndexNames()].sort(),
          );
          expect(h.declaredIndexNames().length).toBeGreaterThan(0);
        });

        it('rejects when the store refuses the build', async () => {
          await expect(h.brokenPort().ensureIndexes()).rejects.toThrow();
        });
      });
    });

    describe('the admin state changes on a campaign (#6400 Part 22)', () => {
      const EDITABLE = ['draft', 'scheduled', 'review_required'];
      const IN_FLIGHT = ['sending'];
      const NOT_EDITABLE = ['sending', 'sent', 'cancelled'];
      const at = new Date('2026-11-17T09:00:00.000Z');
      const stamp = new Date('2026-11-01T00:00:00.000Z');

      /** A campaign with every field the six changes read, set or remove. */
      const full = (
        id: Types.ObjectId,
        overrides: Record<string, unknown> = {},
      ) => ({
        _id: id,
        name: 'Old name',
        market: 'TH',
        status: 'scheduled',
        copy: { en: { title: 'Old', body: 'old body' } },
        audience: { markets: ['TH'] },
        channels: ['push'],
        path: '/old',
        category: 'service',
        expires_at: new Date('2027-01-01T00:00:00Z'),
        scheduled_at: new Date('2026-12-01T00:00:00Z'),
        scheduled_recipient_count: 4,
        schedule_attempts: 2,
        schedule_actual_recipient_count: 5,
        schedule_review_reason: 'drift',
        schedule_lease_token: 'lease-1',
        schedule_lease_expires_at: new Date('2026-11-02T00:00:00Z'),
        created_by: 'writer-1',
        updated_by: 'writer-1',
        approval_required: false,
        approved_by: 'admin-2',
        approved_at: new Date('2026-11-03T00:00:00Z'),
        approved_content_hash: 'hash-old',
        send_back: { note: 'fix', by: 'admin-3', at: stamp },
        retracted_at: null,
        dispatched_count: 7,
        send_token: 'send-token-1',
        createdAt: stamp,
        updatedAt: stamp,
        ...overrides,
      });

      /**
       * The stored campaign after a write is the one from before, with
       * exactly `set` written and exactly `removed` gone, apart from the
       * `updatedAt` stamp, which moves forward. The answered row is the stored
       * one.
       */
      const expectWritten = async (
        id: Types.ObjectId,
        before: Record<string, unknown>,
        row: unknown,
        set: Record<string, unknown>,
        removed: string[],
      ) => {
        const after = await h.stored(id);
        expectPlainRow(row as never);
        const expected: Record<string, unknown> = { ...before, ...set };
        for (const key of removed) delete expected[key];
        const { updatedAt, ...rest } = after as Record<string, unknown>;
        const { updatedAt: _before, ...expectedRest } = expected;
        expect(rest).toEqual(expectedRest);
        expect((updatedAt as Date).getTime()).toBeGreaterThan(stamp.getTime());
        expect(row).toEqual(after);
      };

      const expectUntouched = async (
        id: Types.ObjectId,
        before: Record<string, unknown>,
      ) => {
        expect(await h.stored(id)).toEqual(before);
      };

      const storeFull = async (
        overrides: Record<string, unknown> = {},
        id = new Types.ObjectId(),
      ) => {
        const row = full(id, overrides);
        await h.store(row);
        return { id, before: row as Record<string, unknown> };
      };

      describe('saveEdits', () => {
        const edit = (overrides: Record<string, unknown> = {}) => ({
          name: 'New name',
          copy: { en: { title: 'New', body: 'new body' } },
          audience: { markets: ['TH'], countries: ['TH'] },
          channels: ['push', 'inbox'],
          path: '/new',
          status: 'draft' as const,
          scheduled_at: null,
          ...overrides,
        });
        const allOptional = {
          scheduled_recipient_count: 9,
          category: 'promotional',
          expires_at: new Date('2028-01-01T00:00:00Z'),
          updated_by: 'writer-2',
          status: 'scheduled' as const,
          scheduled_at: new Date('2027-02-01T00:00:00Z'),
        };
        const REMOVED_ALWAYS = [
          'approved_by',
          'approved_at',
          'approved_content_hash',
          'send_back',
          'schedule_actual_recipient_count',
          'schedule_review_reason',
          'schedule_lease_token',
          'schedule_lease_expires_at',
        ];

        it.each(EDITABLE)(
          'writes the edit from %s, with every optional field absent: removes those and leaves the rest',
          async (status) => {
            const { id, before } = await storeFull({ status });
            const input = edit();

            const row = await h.port().saveEdits(id, 'TH', EDITABLE, input);

            await expectWritten(
              id,
              before,
              row,
              {
                name: 'New name',
                copy: input.copy,
                audience: input.audience,
                channels: input.channels,
                path: '/new',
                status: 'draft',
                scheduled_at: null,
                approval_required: true,
                schedule_attempts: 0,
              },
              [
                ...REMOVED_ALWAYS,
                'scheduled_recipient_count',
                'category',
                'expires_at',
              ],
            );
            // updated_by is absent from the edit: it is neither set nor removed.
            expect((await h.stored(id))?.updated_by).toBe('writer-1');
          },
        );

        it('writes every optional field when given, and removes only the always-removed marks', async () => {
          const { id, before } = await storeFull();
          const input = edit(allOptional);

          const row = await h.port().saveEdits(id, 'TH', EDITABLE, input);

          await expectWritten(
            id,
            before,
            row,
            {
              name: 'New name',
              copy: input.copy,
              audience: input.audience,
              channels: input.channels,
              path: '/new',
              status: 'scheduled',
              scheduled_at: allOptional.scheduled_at,
              scheduled_recipient_count: 9,
              category: 'promotional',
              expires_at: allOptional.expires_at,
              updated_by: 'writer-2',
              approval_required: true,
              schedule_attempts: 0,
            },
            REMOVED_ALWAYS,
          );
        });

        it('keeps a zero scheduled_recipient_count and writes an empty path', async () => {
          const { id } = await storeFull();
          await h
            .port()
            .saveEdits(
              id,
              'TH',
              EDITABLE,
              edit({ scheduled_recipient_count: 0, path: '' }),
            );
          const after = await h.stored(id);
          expect(after?.scheduled_recipient_count).toBe(0);
          expect(after?.path).toBe('');
        });

        it('adds each optional field the campaign lacked, one at a time', async () => {
          for (const key of [
            'scheduled_recipient_count',
            'category',
            'expires_at',
            'updated_by',
          ] as const) {
            const bare = new Types.ObjectId();
            const row = full(bare);
            delete (row as Record<string, unknown>)[key];
            await h.store(row);
            await h
              .port()
              .saveEdits(
                bare,
                'TH',
                EDITABLE,
                edit({ [key]: allOptional[key] }),
              );
            expect((await h.stored(bare))?.[key]).toEqual(allOptional[key]);
          }
        });

        it.each(NOT_EDITABLE)(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(
              h.port().saveEdits(id, 'TH', EDITABLE, edit()),
            ).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({ market: 'VN' });
          await expect(
            h.port().saveEdits(id, 'TH', EDITABLE, edit()),
          ).resolves.toBeNull();
          await expect(
            h.port().saveEdits(new Types.ObjectId(), 'VN', EDITABLE, edit()),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty edits at once all apply in turn, and the stored campaign is one whole edit, never a mix', async () => {
          const { id } = await storeFull();
          const inputs = Array.from({ length: 20 }, (_, n) =>
            edit({
              name: `Edit ${n}`,
              path: `/edit-${n}`,
              copy: { en: { title: `T${n}`, body: `B${n}` } },
              ...(n % 2 === 0 ? { category: 'promotional' } : {}),
              ...(n % 3 === 0 ? { updated_by: `writer-${n}` } : {}),
            }),
          );

          const rows = await Promise.all(
            inputs.map((input) =>
              h.port().saveEdits(id, 'TH', EDITABLE, input),
            ),
          );

          // A save keeps the campaign editable, so each one matches in turn.
          expect(rows.filter((row) => row !== null)).toHaveLength(20);
          const after = (await h.stored(id)) as Record<string, unknown>;
          const winner = inputs.find((input) => input.name === after.name)!;
          expect(winner).toBeDefined();
          expect(after.path).toBe(winner.path);
          expect(after.copy).toEqual(winner.copy);
          expect('category' in after).toBe('category' in winner);
          // An edit that names no editor leaves the last one in place, so the
          // editor is the winner's when it names one, else an earlier edit's.
          if ('updated_by' in winner) {
            expect(after.updated_by).toBe(winner.updated_by);
          } else {
            expect([
              'writer-1',
              ...inputs.flatMap((input) =>
                'updated_by' in input ? [input.updated_by] : [],
              ),
            ]).toContain(after.updated_by);
          }
        });

        it('an edit racing a cancel ends in one of the two legal states, never a mix', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ status: 'draft' });
            const [saved, cancelled] = await Promise.all([
              h.port().saveEdits(id, 'TH', EDITABLE, edit()),
              h.port().cancelUnsent(id, 'TH', EDITABLE, at),
            ]);
            const after = (await h.stored(id)) as Record<string, unknown>;
            // The cancel always lands: an edit keeps the campaign editable.
            expect(cancelled).not.toBeNull();
            expect(after.status).toBe('cancelled');
            expect(after.cancelled_at).toEqual(at);
            if (saved) {
              // The edit landed first, the cancel on top of it.
              expect(after.name).toBe('New name');
              expect('approved_by' in after).toBe(false);
            } else {
              // The cancel landed first: the edit wrote nothing.
              expect(after.name).toBe('Old name');
              expect(after.approved_by).toBe('admin-2');
              expect(after.schedule_attempts).toBe(2);
            }
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .saveEdits(new Types.ObjectId(), 'TH', EDITABLE, edit()),
          ).rejects.toThrow();
        });
      });

      describe('cancelUnsent', () => {
        it.each(EDITABLE)(
          'cancels from %s: sets the status, the time and the D5 stamp, and leaves the rest',
          async (status) => {
            const { id, before } = await storeFull({ status });
            const row = await h.port().cancelUnsent(id, 'TH', EDITABLE, at);
            await expectWritten(
              id,
              before,
              row,
              {
                status: 'cancelled',
                cancelled_at: at,
                approval_required: true,
              },
              [],
            );
          },
        );

        it.each(NOT_EDITABLE)(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(
              h.port().cancelUnsent(id, 'TH', EDITABLE, at),
            ).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({ market: 'VN' });
          await expect(
            h.port().cancelUnsent(id, 'TH', EDITABLE, at),
          ).resolves.toBeNull();
          await expect(
            h.port().cancelUnsent(new Types.ObjectId(), 'VN', EDITABLE, at),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty cancels at once: exactly one answers the row, the rest null, and the stored campaign is the winner', async () => {
          const { id } = await storeFull({ status: 'draft' });
          const times = Array.from(
            { length: 20 },
            (_, n) => new Date(at.getTime() + n * 1000),
          );
          const rows = await Promise.all(
            times.map((time) =>
              h.port().cancelUnsent(id, 'TH', EDITABLE, time),
            ),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.status).toBe('cancelled');
          expect(after.cancelled_at).toEqual(won[0]?.cancelled_at);
          expect(times.map(Number)).toContain(
            (after.cancelled_at as Date).getTime(),
          );
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .cancelUnsent(new Types.ObjectId(), 'TH', EDITABLE, at),
          ).rejects.toThrow();
        });
      });

      describe('cancelInFlight', () => {
        it('cancels a sending campaign: sets the status and the time and nothing else, the approval rule included', async () => {
          const { id, before } = await storeFull({ status: 'sending' });
          const row = await h.port().cancelInFlight(id, 'TH', IN_FLIGHT, at);
          await expectWritten(
            id,
            before,
            row,
            { status: 'cancelled', cancelled_at: at },
            [],
          );
          expect((await h.stored(id))?.approval_required).toBe(false);
        });

        it('takes the statuses the caller names, no others', async () => {
          const { id, before } = await storeFull({ status: 'sending' });
          await expect(
            h.port().cancelInFlight(id, 'TH', ['sent'], at),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it.each(['draft', 'scheduled', 'review_required', 'sent', 'cancelled'])(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(
              h.port().cancelInFlight(id, 'TH', IN_FLIGHT, at),
            ).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({
            status: 'sending',
            market: 'VN',
          });
          await expect(
            h.port().cancelInFlight(id, 'TH', IN_FLIGHT, at),
          ).resolves.toBeNull();
          await expect(
            h.port().cancelInFlight(new Types.ObjectId(), 'VN', IN_FLIGHT, at),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty cancels at once: exactly one answers the row, the rest null, and the stored campaign is the winner', async () => {
          const { id } = await storeFull({ status: 'sending' });
          const times = Array.from(
            { length: 20 },
            (_, n) => new Date(at.getTime() + n * 1000),
          );
          const rows = await Promise.all(
            times.map((time) =>
              h.port().cancelInFlight(id, 'TH', IN_FLIGHT, time),
            ),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.cancelled_at).toEqual(won[0]?.cancelled_at);
        });

        it('a cancel racing the finish of the send ends in one legal state: sent or cancelled, never both', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ status: 'sending' });
            const [cancelled, finished] = await Promise.all([
              h.port().cancelInFlight(id, 'TH', IN_FLIGHT, at),
              h.port().finishSending(id, 'send-token-1', at),
            ]);
            const after = (await h.stored(id)) as Record<string, unknown>;
            if (cancelled) {
              expect(finished).toBe('lost');
              expect(after.status).toBe('cancelled');
              expect(after.sent_at).toBeUndefined();
            } else {
              expect(finished).toBe('applied');
              expect(after.status).toBe('sent');
              expect(after.cancelled_at).toBeUndefined();
            }
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .cancelInFlight(new Types.ObjectId(), 'TH', IN_FLIGHT, at),
          ).rejects.toThrow();
        });
      });

      describe('approve', () => {
        const approval = {
          by: 'admin-9',
          at,
          contentHash: 'hash-new',
        };

        it.each(EDITABLE)(
          'records the approval from %s against the stored version: sets the three fields, removes send_back, leaves the rest',
          async (status) => {
            const { id, before } = await storeFull({ status });
            const row = await h
              .port()
              .approve(id, 'TH', EDITABLE, stamp, approval);
            await expectWritten(
              id,
              before,
              row,
              {
                approved_by: 'admin-9',
                approved_at: at,
                approved_content_hash: 'hash-new',
              },
              ['send_back'],
            );
          },
        );

        it('does not check the version when none is given', async () => {
          const { id, before } = await storeFull();
          const row = await h
            .port()
            .approve(id, 'TH', EDITABLE, undefined, approval);
          await expectWritten(
            id,
            before,
            row,
            {
              approved_by: 'admin-9',
              approved_at: at,
              approved_content_hash: 'hash-new',
            },
            ['send_back'],
          );
        });

        it.each(NOT_EDITABLE)(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(
              h.port().approve(id, 'TH', EDITABLE, stamp, approval),
            ).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for a version that is not the stored one, even 1 ms off', async () => {
          const { id, before } = await storeFull();
          for (const wrong of [
            new Date(stamp.getTime() - 1),
            new Date(stamp.getTime() + 1),
            new Date('2020-01-01T00:00:00Z'),
          ]) {
            await expect(
              h.port().approve(id, 'TH', EDITABLE, wrong, approval),
            ).resolves.toBeNull();
          }
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({ market: 'VN' });
          await expect(
            h.port().approve(id, 'TH', EDITABLE, stamp, approval),
          ).resolves.toBeNull();
          await expect(
            h
              .port()
              .approve(new Types.ObjectId(), 'VN', EDITABLE, stamp, approval),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty admins approving the same version at once: exactly one answers the row, the rest null, and the stored campaign is the winner', async () => {
          const { id } = await storeFull();
          const admins = Array.from({ length: 20 }, (_, n) => ({
            by: `admin-${n}`,
            at: new Date(at.getTime() + n * 1000),
            contentHash: `hash-${n}`,
          }));
          const rows = await Promise.all(
            admins.map((one) =>
              h.port().approve(id, 'TH', EDITABLE, stamp, one),
            ),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          const winner = admins.find((one) => one.by === after.approved_by)!;
          expect(winner).toBeDefined();
          expect(after.approved_at).toEqual(winner.at);
          expect(after.approved_content_hash).toBe(winner.contentHash);
          expect(won[0]?.approved_by).toBe(winner.by);
        });

        it('an approval racing a send-back on the same version: exactly one wins, and the stored campaign is that one whole', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ status: 'scheduled' });
            const [approved, sentBack] = await Promise.all([
              h.port().approve(id, 'TH', EDITABLE, stamp, approval),
              h.port().sendBack(id, 'TH', EDITABLE, stamp, {
                note: 'again',
                by: 'admin-3',
                at,
              }),
            ]);
            expect(
              [approved, sentBack].filter((row) => row !== null),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            if (approved) {
              expect(after.approved_by).toBe('admin-9');
              expect(after.status).toBe('scheduled');
              expect('send_back' in after).toBe(false);
              expect(after.schedule_attempts).toBe(2);
            } else {
              expect(after.status).toBe('draft');
              expect(after.send_back).toEqual({
                note: 'again',
                by: 'admin-3',
                at,
              });
              expect('approved_by' in after).toBe(false);
            }
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .approve(new Types.ObjectId(), 'TH', EDITABLE, stamp, approval),
          ).rejects.toThrow();
        });
      });

      describe('sendBack', () => {
        const note = { note: 'Please fix the copy', by: 'admin-9', at };
        const REMOVED = [
          'approved_by',
          'approved_at',
          'approved_content_hash',
          'scheduled_recipient_count',
          'schedule_actual_recipient_count',
          'schedule_review_reason',
          'schedule_lease_token',
          'schedule_lease_expires_at',
        ];

        it.each(EDITABLE)(
          'sends back from %s against the stored version: sets the draft state and the note, removes the marks, leaves the rest',
          async (status) => {
            const { id, before } = await storeFull({ status });
            const row = await h
              .port()
              .sendBack(id, 'TH', EDITABLE, stamp, note);
            await expectWritten(
              id,
              before,
              row,
              {
                status: 'draft',
                scheduled_at: null,
                schedule_attempts: 0,
                send_back: note,
              },
              REMOVED,
            );
          },
        );

        it('does not check the version when none is given', async () => {
          const { id, before } = await storeFull();
          const row = await h
            .port()
            .sendBack(id, 'TH', EDITABLE, undefined, note);
          await expectWritten(
            id,
            before,
            row,
            {
              status: 'draft',
              scheduled_at: null,
              schedule_attempts: 0,
              send_back: note,
            },
            REMOVED,
          );
        });

        it.each(NOT_EDITABLE)(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(
              h.port().sendBack(id, 'TH', EDITABLE, stamp, note),
            ).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for a version that is not the stored one, even 1 ms off', async () => {
          const { id, before } = await storeFull();
          for (const wrong of [
            new Date(stamp.getTime() - 1),
            new Date(stamp.getTime() + 1),
          ]) {
            await expect(
              h.port().sendBack(id, 'TH', EDITABLE, wrong, note),
            ).resolves.toBeNull();
          }
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({ market: 'VN' });
          await expect(
            h.port().sendBack(id, 'TH', EDITABLE, stamp, note),
          ).resolves.toBeNull();
          await expect(
            h
              .port()
              .sendBack(new Types.ObjectId(), 'VN', EDITABLE, stamp, note),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty reviewers sending back the same version at once: exactly one answers the row, the rest null, and the stored note is the winner', async () => {
          const { id } = await storeFull();
          const notes = Array.from({ length: 20 }, (_, n) => ({
            note: `note ${n}`,
            by: `admin-${n}`,
            at: new Date(at.getTime() + n * 1000),
          }));
          const rows = await Promise.all(
            notes.map((one) =>
              h.port().sendBack(id, 'TH', EDITABLE, stamp, one),
            ),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(notes).toContainEqual(after.send_back);
          expect(won[0]?.send_back).toEqual(after.send_back);
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .sendBack(new Types.ObjectId(), 'TH', EDITABLE, stamp, note),
          ).rejects.toThrow();
        });
      });

      describe('retract', () => {
        const retraction = { at, by: 'admin-9', reason: 'Wrong offer' };

        it('retracts a sent campaign: sets the three fields and leaves the rest', async () => {
          const { id, before } = await storeFull({ status: 'sent' });
          const row = await h.port().retract(id, 'TH', retraction);
          await expectWritten(
            id,
            before,
            row,
            {
              retracted_at: at,
              retracted_by: 'admin-9',
              retract_reason: 'Wrong offer',
            },
            [],
          );
        });

        it('retracts a sent campaign that has no retracted_at at all', async () => {
          const id = new Types.ObjectId();
          const row = full(id, { status: 'sent' });
          delete (row as Record<string, unknown>).retracted_at;
          await h.store(row);
          await expect(
            h.port().retract(id, 'TH', retraction),
          ).resolves.toMatchObject({ _id: id, retracted_by: 'admin-9' });
        });

        it.each([
          'draft',
          'scheduled',
          'review_required',
          'sending',
          'cancelled',
        ])('answers null and writes nothing from %s', async (status) => {
          const { id, before } = await storeFull({ status });
          await expect(
            h.port().retract(id, 'TH', retraction),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing for a campaign already retracted', async () => {
          const { id, before } = await storeFull({
            status: 'sent',
            retracted_at: new Date('2026-11-05T00:00:00Z'),
            retracted_by: 'admin-1',
            retract_reason: 'first',
          });
          await expect(
            h.port().retract(id, 'TH', retraction),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({
            status: 'sent',
            market: 'VN',
          });
          await expect(
            h.port().retract(id, 'TH', retraction),
          ).resolves.toBeNull();
          await expect(
            h.port().retract(new Types.ObjectId(), 'VN', retraction),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('twenty retractions at once: exactly one answers the row, the rest null, and the stored record is the winner', async () => {
          const { id } = await storeFull({ status: 'sent' });
          const ones = Array.from({ length: 20 }, (_, n) => ({
            at: new Date(at.getTime() + n * 1000),
            by: `admin-${n}`,
            reason: `reason ${n}`,
          }));
          const rows = await Promise.all(
            ones.map((one) => h.port().retract(id, 'TH', one)),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          const winner = ones.find((one) => one.by === after.retracted_by)!;
          expect(winner).toBeDefined();
          expect(after.retracted_at).toEqual(winner.at);
          expect(after.retract_reason).toBe(winner.reason);
        });

        it('throws on a database failure', async () => {
          await expect(
            h.brokenPort().retract(new Types.ObjectId(), 'TH', retraction),
          ).rejects.toThrow();
        });
      });
    });

    describe("the two paths that start a send and the scheduler's marks (#6400 Part 23)", () => {
      const EDITABLE = ['draft', 'scheduled', 'review_required'];
      const NOT_EDITABLE = ['sending', 'sent', 'cancelled'];
      const stamp = new Date('2026-11-01T00:00:00.000Z');
      const at = new Date('2026-11-17T09:00:00.000Z');
      const leaseEnds = new Date(at.getTime() + 60_000);
      const PIN = { approvedBy: 'admin-2', approvedContentHash: 'hash-1' };
      const audit = {
        audience_count: 12,
        counts_match: true,
        audited_at: at,
      };
      const startOf = (overrides: Record<string, unknown> = {}) => ({
        status: 'sending' as 'sending' | 'sent',
        sendToken: 'send-new',
        startedAt: at,
        recipientCount: 12,
        sentAt: null as Date | null,
        ...overrides,
      });

      /** A campaign with every field the five writes read, set or remove. */
      const full = (
        id: Types.ObjectId,
        overrides: Record<string, unknown> = {},
      ) => ({
        _id: id,
        name: 'Songkran',
        market: 'TH',
        status: 'scheduled',
        copy: { en: { title: 'T', body: 'B' } },
        audience: { markets: ['TH'] },
        channels: ['push'],
        path: '/wallet',
        scheduled_at: new Date('2026-11-17T08:00:00.000Z'),
        scheduled_recipient_count: 4,
        schedule_attempts: 2,
        schedule_actual_recipient_count: 5,
        schedule_review_reason: 'audience_drift',
        schedule_lease_token: 'lease-1',
        schedule_lease_expires_at: new Date('2026-11-17T08:30:00.000Z'),
        send_token: 'send-old',
        send_started_at: new Date('2026-11-02T00:00:00.000Z'),
        sent_at: new Date('2026-11-02T01:00:00.000Z'),
        cancelled_at: new Date('2026-11-02T02:00:00.000Z'),
        recipient_count: 3,
        dispatched_count: 7,
        sent_by: 'old-sender',
        audience_audit: { audience_count: 1 },
        created_by: 'writer-1',
        updated_by: 'writer-1',
        approval_required: false,
        approved_by: 'admin-2',
        approved_at: new Date('2026-11-03T00:00:00.000Z'),
        approved_content_hash: 'hash-1',
        send_back: { note: 'fix', by: 'admin-3', at: stamp },
        retracted_at: null,
        createdAt: stamp,
        updatedAt: stamp,
        ...overrides,
      });

      const storeFull = async (
        overrides: Record<string, unknown> = {},
        id = new Types.ObjectId(),
      ) => {
        const row = full(id, overrides);
        await h.store(row);
        return { id, before: row as Record<string, unknown> };
      };

      /**
       * The stored campaign after a write is the one from before, with exactly
       * `set` written and exactly `removed` gone, apart from the `updatedAt`
       * stamp, which moves forward. A row that was answered is the stored one.
       */
      const expectChanged = async (
        id: Types.ObjectId,
        before: Record<string, unknown>,
        set: Record<string, unknown>,
        removed: string[],
        row?: unknown,
      ) => {
        const after = (await h.stored(id)) as Record<string, unknown>;
        const expected: Record<string, unknown> = { ...before, ...set };
        for (const key of removed) delete expected[key];
        const { updatedAt, ...rest } = after;
        const { updatedAt: _before, ...expectedRest } = expected;
        expect(rest).toEqual(expectedRest);
        expect((updatedAt as Date).getTime()).toBeGreaterThan(stamp.getTime());
        if (row !== undefined) {
          expectPlainRow(row as never);
          expect(row).toEqual(after);
        }
      };

      const expectUntouched = async (
        id: Types.ObjectId,
        before: Record<string, unknown>,
      ) => {
        expect(await h.stored(id)).toEqual(before);
      };

      /** What a full claim writes, for the start given. */
      const sendSet = (
        start: ReturnType<typeof startOf>,
        extra: Record<string, unknown> = {},
      ) => ({
        status: start.status,
        send_token: start.sendToken,
        send_started_at: start.startedAt,
        recipient_count: start.recipientCount,
        dispatched_count: 0,
        sent_at: start.sentAt,
        approval_required: true,
        ...extra,
      });

      describe('claimForSend', () => {
        const claim = (
          id: Types.ObjectId,
          overrides: {
            market?: string;
            statuses?: readonly string[];
            version?: Date | undefined;
            pin?: typeof PIN;
            start?: Record<string, unknown>;
          } = {},
        ) =>
          h
            .port()
            .claimForSend(
              id,
              overrides.market ?? 'TH',
              overrides.statuses ?? EDITABLE,
              'version' in overrides ? overrides.version : stamp,
              overrides.pin ?? PIN,
              startOf(overrides.start) as never,
            );
        const sentSet = (extra: Record<string, unknown> = {}) =>
          sendSet(startOf(), { cancelled_at: null, ...extra });

        it.each(EDITABLE)(
          'claims from %s: sets the send fields, the sender and the audit, nulls cancelled_at, leaves the rest',
          async (status) => {
            const { id, before } = await storeFull({ status });
            const row = await claim(id, {
              start: { sentBy: 'sender-1', audit },
            });
            await expectChanged(
              id,
              before,
              sentSet({ sent_by: 'sender-1', audience_audit: audit }),
              [],
              row,
            );
          },
        );

        it('claims an empty send as sent, with the finish time it was given', async () => {
          const { id, before } = await storeFull({ status: 'draft' });
          const row = await claim(id, {
            start: {
              status: 'sent',
              recipientCount: 0,
              sentAt: at,
              sentBy: 'sender-1',
            },
          });
          await expectChanged(
            id,
            before,
            sendSet(
              startOf({ status: 'sent', recipientCount: 0, sentAt: at }),
              {
                cancelled_at: null,
                sent_by: 'sender-1',
              },
            ),
            [],
            row,
          );
        });

        it('with no sender and no audit given, leaves the stored sent_by and audience_audit as they were', async () => {
          const { id, before } = await storeFull({ status: 'draft' });
          const row = await claim(id);
          await expectChanged(id, before, sentSet(), [], row);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.sent_by).toBe('old-sender');
          expect(after.audience_audit).toEqual({ audience_count: 1 });
        });

        it('with only a sender given, writes sent_by and not the audit; with only an audit, the audit and not sent_by', async () => {
          const one = await storeFull({ status: 'draft' });
          await claim(one.id, { start: { sentBy: 'sender-1' } });
          await expectChanged(
            one.id,
            one.before,
            sentSet({ sent_by: 'sender-1' }),
            [],
          );
          const two = await storeFull({ status: 'draft' });
          await claim(two.id, { start: { audit } });
          await expectChanged(
            two.id,
            two.before,
            sentSet({ audience_audit: audit }),
            [],
          );
        });

        it('with no version given, claims whatever version is stored, also a row with no updatedAt', async () => {
          const { id, before } = await storeFull({
            updatedAt: new Date('2026-11-09T00:00:00.000Z'),
          });
          const row = await claim(id, { version: undefined });
          await expectChanged(id, before, sentSet(), [], row);
          const bare = new Types.ObjectId();
          const legacy = full(bare);
          delete (legacy as Record<string, unknown>).updatedAt;
          await h.store(legacy);
          await expect(
            claim(bare, { version: undefined }),
          ).resolves.toMatchObject({ _id: bare, status: 'sending' });
        });

        it('answers null and writes nothing for a version that is not the stored one, even 1 ms off', async () => {
          const { id, before } = await storeFull();
          for (const wrong of [
            new Date(stamp.getTime() - 1),
            new Date(stamp.getTime() + 1),
            new Date('2020-01-01T00:00:00Z'),
          ]) {
            await expect(claim(id, { version: wrong })).resolves.toBeNull();
          }
          await expectUntouched(id, before);
        });

        it.each(NOT_EDITABLE)(
          'answers null and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(claim(id)).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for another market and for an unknown id', async () => {
          const { id, before } = await storeFull({ market: 'VN' });
          await expect(claim(id)).resolves.toBeNull();
          await expect(claim(new Types.ObjectId())).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing when the approver is not the stored one', async () => {
          const { id, before } = await storeFull();
          await expect(
            claim(id, { pin: { ...PIN, approvedBy: 'admin-9' } }),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing when the content hash is not the stored one', async () => {
          const { id, before } = await storeFull();
          await expect(
            claim(id, { pin: { ...PIN, approvedContentHash: 'hash-9' } }),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing for a campaign with no approval, whatever empty pin the caller sends', async () => {
          const id = new Types.ObjectId();
          const row = full(id);
          delete (row as Record<string, unknown>).approved_by;
          delete (row as Record<string, unknown>).approved_content_hash;
          await h.store(row);
          await expect(
            claim(id, { pin: { approvedBy: '', approvedContentHash: '' } }),
          ).resolves.toBeNull();
          await expectUntouched(id, row as Record<string, unknown>);
        });

        it('twenty sends at once on one approved campaign: exactly one answers the row, 19 null, and the stored send_token is the winner', async () => {
          const { id } = await storeFull({ status: 'draft' });
          const tokens = Array.from({ length: 20 }, (_, n) => `send-${n}`);
          const rows = await Promise.all(
            tokens.map((sendToken) =>
              claim(id, { start: { sendToken, sentBy: sendToken } }),
            ),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          expect(rows.filter((row) => row === null)).toHaveLength(19);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(tokens).toContain(after.send_token);
          expect(after.sent_by).toBe(after.send_token);
          expect(won[0]?.send_token).toBe(after.send_token);
          expect(after.status).toBe('sending');
        });

        it('a send racing a cancel: exactly one wins, and the campaign is never both sending and cancelled', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({
              status: 'scheduled',
              cancelled_at: null,
            });
            const [claimed, cancelled] = await Promise.all([
              claim(id),
              h.port().cancelUnsent(id, 'TH', EDITABLE, at),
            ]);
            expect(
              [claimed, cancelled].filter((row) => row !== null),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            if (claimed) {
              expect(after.status).toBe('sending');
              expect(after.send_token).toBe('send-new');
              expect(after.cancelled_at).toBeNull();
            } else {
              expect(after.status).toBe('cancelled');
              expect(after.cancelled_at).toEqual(at);
              expect(after.send_token).toBe('send-old');
            }
          }
        });

        it('a send racing an edit: exactly one wins, and a sending campaign was never edited after the claim', async () => {
          const edit = {
            name: 'Edited',
            copy: { en: { title: 'N', body: 'n' } },
            audience: { markets: ['TH'] },
            channels: ['push'],
            path: '/new',
            status: 'draft' as const,
            scheduled_at: null,
          };
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ status: 'scheduled' });
            const [claimed, edited] = await Promise.all([
              claim(id),
              h.port().saveEdits(id, 'TH', EDITABLE, edit),
            ]);
            expect(
              [claimed, edited].filter((row) => row !== null),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            if (claimed) {
              expect(after.status).toBe('sending');
              expect(after.name).toBe('Songkran');
              expect(after.approved_by).toBe('admin-2');
              expect(after.send_token).toBe('send-new');
            } else {
              expect(after.status).toBe('draft');
              expect(after.name).toBe('Edited');
              expect('approved_by' in after).toBe(false);
              expect(after.send_token).toBe('send-old');
            }
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .claimForSend(
                new Types.ObjectId(),
                'TH',
                EDITABLE,
                stamp,
                PIN,
                startOf() as never,
              ),
          ).rejects.toThrow();
        });
      });

      describe('leaseDueSchedule', () => {
        const lease = (token = 'lease-new', now = at) =>
          h
            .port()
            .leaseDueSchedule(now, token, new Date(now.getTime() + 60_000));
        const leaseSet = (token = 'lease-new', attempts = 3) => ({
          schedule_lease_token: token,
          schedule_lease_expires_at: leaseEnds,
          schedule_attempts: attempts,
        });
        /** A due campaign that never held a lease: the two lease fields absent. */
        const storeDue = async (
          overrides: Record<string, unknown> = {},
          id = new Types.ObjectId(),
        ) => {
          const row = full(id, overrides) as Record<string, unknown>;
          delete row.schedule_lease_token;
          delete row.schedule_lease_expires_at;
          await h.store(row as never);
          return { id, before: row };
        };

        it('leases a due campaign that never held a lease: sets the token and the expiry it was given, adds 1 to the attempts, leaves the rest, answers the row after the write', async () => {
          const { id, before } = await storeDue();
          const row = await lease();
          await expectChanged(id, before, leaseSet(), [], row);
          expect(row?.schedule_attempts).toBe(3);
        });

        it('starts the attempts from 1 for a campaign with no counter', async () => {
          const id = new Types.ObjectId();
          const row = full(id) as Record<string, unknown>;
          delete row.schedule_lease_token;
          delete row.schedule_lease_expires_at;
          delete row.schedule_attempts;
          await h.store(row as never);
          const leased = await lease();
          await expectChanged(id, row, leaseSet('lease-new', 1), [], leased);
        });

        it('takes a lease that expired, also one that expires this very moment, and replaces its token', async () => {
          for (const ended of [
            new Date(at.getTime() - 1),
            at,
            new Date('2026-01-01T00:00:00Z'),
          ]) {
            await h.reset();
            const { id, before } = await storeFull({
              schedule_lease_expires_at: ended,
            });
            const row = await lease('lease-b');
            await expectChanged(id, before, leaseSet('lease-b'), [], row);
          }
        });

        it('does not take a live lease: answers null and writes nothing', async () => {
          const { id, before } = await storeFull({
            schedule_lease_expires_at: new Date(at.getTime() + 1),
          });
          await expect(lease('lease-b')).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('does not take a lease whose stored expiry is null, as before', async () => {
          const { id, before } = await storeFull({
            schedule_lease_expires_at: null,
          });
          await expect(lease('lease-b')).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('takes a campaign due this very moment and not one due a millisecond later', async () => {
          const later = await storeDue({
            scheduled_at: new Date(at.getTime() + 1),
          });
          await expect(lease()).resolves.toBeNull();
          await expectUntouched(later.id, later.before);
          const exact = await storeDue({ scheduled_at: at });
          await expect(lease()).resolves.toMatchObject({ _id: exact.id });
        });

        it.each(['draft', 'review_required', 'sending', 'sent', 'cancelled'])(
          'answers null and writes nothing for a due campaign that is %s',
          async (status) => {
            const { id, before } = await storeDue({ status });
            await expect(lease()).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing for a scheduled campaign with no scheduled_at or a null one', async () => {
          const none = new Types.ObjectId();
          const row = full(none) as Record<string, unknown>;
          delete row.scheduled_at;
          delete row.schedule_lease_token;
          delete row.schedule_lease_expires_at;
          await h.store(row as never);
          const nulled = await storeDue({ scheduled_at: null });
          await expect(lease()).resolves.toBeNull();
          await expectUntouched(none, row);
          await expectUntouched(nulled.id, nulled.before);
        });

        it('answers null when nothing is stored', async () => {
          await expect(lease()).resolves.toBeNull();
        });

        it('leases the campaign scheduled earliest first, one per call, then null', async () => {
          const second = await storeDue({
            scheduled_at: new Date('2026-11-17T07:00:00.000Z'),
          });
          const third = await storeDue({
            scheduled_at: new Date('2026-11-17T08:00:00.000Z'),
          });
          const first = await storeDue({
            scheduled_at: new Date('2026-11-16T23:00:00.000Z'),
          });
          const order = [
            await lease('lease-1'),
            await lease('lease-2'),
            await lease('lease-3'),
          ];
          expect(order.map((row) => row?._id)).toEqual([
            first.id,
            second.id,
            third.id,
          ]);
          await expect(lease('lease-4')).resolves.toBeNull();
        });

        it('twenty callers at once with ONE due campaign: exactly one gets it, and the stored lease is theirs', async () => {
          const { id } = await storeDue();
          const tokens = Array.from({ length: 20 }, (_, n) => `lease-${n}`);
          const rows = await Promise.all(tokens.map((token) => lease(token)));
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(tokens).toContain(after.schedule_lease_token);
          expect(won[0]?.schedule_lease_token).toBe(after.schedule_lease_token);
          expect(after.schedule_attempts).toBe(3);
        });

        it('twenty callers at once with THREE due campaigns: each is leased by exactly one caller, and every answer is the stored lease of its own caller', async () => {
          const ids = [];
          for (let n = 0; n < 3; n += 1) {
            ids.push(
              (
                await storeDue({
                  scheduled_at: new Date(`2026-11-17T0${n}:00:00.000Z`),
                })
              ).id,
            );
          }
          const tokens = Array.from({ length: 20 }, (_, n) => `lease-${n}`);
          const rows = await Promise.all(tokens.map((token) => lease(token)));
          const won = rows.flatMap((row, n) =>
            row ? [{ row, token: tokens[n] }] : [],
          );
          expect(won).toHaveLength(3);
          expect(rows.filter((row) => row === null)).toHaveLength(17);
          expect(new Set(won.map(({ row }) => String(row._id)))).toEqual(
            new Set(ids.map(String)),
          );
          for (const { row, token } of won) {
            const after = (await h.stored(row._id)) as Record<string, unknown>;
            expect(row.schedule_lease_token).toBe(token);
            expect(after.schedule_lease_token).toBe(token);
            expect(after.schedule_attempts).toBe(3);
          }
        });

        it('a lease that expired can be taken again by a second caller, and the first caller then loses its claim', async () => {
          const { id } = await storeDue();
          await expect(lease('lease-a')).resolves.toMatchObject({ _id: id });
          await expect(lease('lease-b')).resolves.toBeNull();
          const later = new Date(at.getTime() + 60_000);
          await expect(lease('lease-b', later)).resolves.toMatchObject({
            _id: id,
            schedule_lease_token: 'lease-b',
            schedule_attempts: 4,
          });
          await expect(
            h.port().claimScheduledSend(id, 'lease-a', PIN, startOf() as never),
          ).resolves.toBeNull();
        });

        it('throws on a database failure', async () => {
          await expect(
            h.brokenPort().leaseDueSchedule(at, 'lease-new', leaseEnds),
          ).rejects.toThrow();
        });
      });

      describe('claimScheduledSend', () => {
        const claim = (
          id: Types.ObjectId,
          overrides: {
            token?: string;
            pin?: typeof PIN;
            start?: Record<string, unknown>;
          } = {},
        ) =>
          h
            .port()
            .claimScheduledSend(
              id,
              overrides.token ?? 'lease-1',
              overrides.pin ?? PIN,
              startOf(overrides.start) as never,
            );
        const LEASE_FIELDS = [
          'schedule_lease_token',
          'schedule_lease_expires_at',
        ];

        it('claims a leased scheduled campaign: sets the send fields and the audit, removes the lease, leaves the rest (no sender, cancelled_at untouched)', async () => {
          const { id, before } = await storeFull();
          const row = await claim(id, { start: { audit } });
          await expectChanged(
            id,
            before,
            sendSet(startOf(), { audience_audit: audit }),
            LEASE_FIELDS,
            row,
          );
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.sent_by).toBe('old-sender');
          expect(after.cancelled_at).toEqual(before.cancelled_at);
        });

        it('without an audit, leaves the stored audience_audit as it was', async () => {
          const { id, before } = await storeFull();
          const row = await claim(id);
          await expectChanged(
            id,
            before,
            sendSet(startOf()),
            LEASE_FIELDS,
            row,
          );
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.audience_audit).toEqual({ audience_count: 1 });
        });

        it('claims an empty send as sent, with the finish time it was given', async () => {
          const { id, before } = await storeFull();
          const start = startOf({
            status: 'sent',
            recipientCount: 0,
            sentAt: at,
          });
          const row = await claim(id, { start });
          await expectChanged(id, before, sendSet(start), LEASE_FIELDS, row);
        });

        it('answers null and writes nothing for a stale lease token, another campaign’s token and a campaign with no lease', async () => {
          const { id, before } = await storeFull();
          await expect(claim(id, { token: 'lease-0' })).resolves.toBeNull();
          await expect(claim(id, { token: '' })).resolves.toBeNull();
          await expectUntouched(id, before);
          const bare = new Types.ObjectId();
          const row = full(bare) as Record<string, unknown>;
          delete row.schedule_lease_token;
          delete row.schedule_lease_expires_at;
          await h.store(row as never);
          await expect(claim(bare)).resolves.toBeNull();
          await expectUntouched(bare, row);
        });

        it.each(['draft', 'review_required', 'sending', 'sent', 'cancelled'])(
          'answers null and writes nothing from %s, even with the right lease token',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(claim(id)).resolves.toBeNull();
            await expectUntouched(id, before);
          },
        );

        it('answers null and writes nothing when the approver is not the stored one', async () => {
          const { id, before } = await storeFull();
          await expect(
            claim(id, { pin: { ...PIN, approvedBy: 'admin-9' } }),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null and writes nothing when the content hash is not the stored one', async () => {
          const { id, before } = await storeFull();
          await expect(
            claim(id, { pin: { ...PIN, approvedContentHash: 'hash-9' } }),
          ).resolves.toBeNull();
          await expectUntouched(id, before);
        });

        it('answers null for an unknown id', async () => {
          await storeFull();
          await expect(claim(new Types.ObjectId())).resolves.toBeNull();
        });

        it('twenty claims at once with the same lease: exactly one answers the row, 19 null, and the stored send_token is the winner', async () => {
          const { id } = await storeFull();
          const tokens = Array.from({ length: 20 }, (_, n) => `send-${n}`);
          const rows = await Promise.all(
            tokens.map((sendToken) => claim(id, { start: { sendToken } })),
          );
          const won = rows.filter((row) => row !== null);
          expect(won).toHaveLength(1);
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(won[0]?.send_token).toBe(after.send_token);
          expect(tokens).toContain(after.send_token);
          expect('schedule_lease_token' in after).toBe(false);
        });

        it('a claim racing the cancel of a leased schedule: exactly one wins, never a sending campaign that was also cancelled', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ cancelled_at: null });
            const [claimed, cancelled] = await Promise.all([
              claim(id),
              h.port().cancelUnsent(id, 'TH', EDITABLE, at),
            ]);
            expect(
              [claimed, cancelled].filter((row) => row !== null),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            expect(after.status).toBe(claimed ? 'sending' : 'cancelled');
            if (!claimed) expect(after.send_token).toBe('send-old');
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .claimScheduledSend(
                new Types.ObjectId(),
                'lease-1',
                PIN,
                startOf() as never,
              ),
          ).rejects.toThrow();
        });
      });

      describe('markSendNeedsReview', () => {
        const mark = (
          id: Types.ObjectId,
          token = 'send-old',
          count = 6,
          reason = 'scheduler_error',
        ) => h.port().markSendNeedsReview(id, token, reason as never, count);

        it('marks a sending campaign under its token: sets the status, the reason and the count, leaves the rest, answers applied', async () => {
          const { id, before } = await storeFull({ status: 'sending' });
          await expect(mark(id)).resolves.toBe('applied');
          await expectChanged(
            id,
            before,
            {
              status: 'review_required',
              schedule_review_reason: 'scheduler_error',
              schedule_actual_recipient_count: 6,
            },
            [],
          );
        });

        it('writes a count of 0 as 0', async () => {
          const { id } = await storeFull({ status: 'sending' });
          await expect(mark(id, 'send-old', 0)).resolves.toBe('applied');
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.schedule_actual_recipient_count).toBe(0);
        });

        it.each(['draft', 'scheduled', 'review_required', 'sent', 'cancelled'])(
          'answers lost and writes nothing from %s',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(mark(id)).resolves.toBe('lost');
            await expectUntouched(id, before);
          },
        );

        it('answers lost and writes nothing for another token, a campaign with no token and an unknown id', async () => {
          const { id, before } = await storeFull({ status: 'sending' });
          await expect(mark(id, 'send-other')).resolves.toBe('lost');
          await expectUntouched(id, before);
          const bare = new Types.ObjectId();
          const row = full(bare, { status: 'sending' }) as Record<
            string,
            unknown
          >;
          delete row.send_token;
          await h.store(row as never);
          await expect(mark(bare)).resolves.toBe('lost');
          await expect(mark(bare, '')).resolves.toBe('lost');
          await expectUntouched(bare, row);
          await expect(mark(new Types.ObjectId())).resolves.toBe('lost');
        });

        it('twenty marks at once: exactly one is applied, the rest lost', async () => {
          const { id } = await storeFull({ status: 'sending' });
          const answers = await Promise.all(
            Array.from({ length: 20 }, (_, n) => mark(id, 'send-old', n)),
          );
          expect(answers.filter((one) => one === 'applied')).toHaveLength(1);
          expect(answers.filter((one) => one === 'lost')).toHaveLength(19);
        });

        it('a mark racing the finish of the same send: exactly one wins, and the campaign is one whole state', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull({ status: 'sending' });
            const [marked, finished] = await Promise.all([
              mark(id),
              h.port().finishSending(id, 'send-old', at),
            ]);
            expect(
              [marked, finished].filter((one) => one === 'applied'),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            if (marked === 'applied') {
              expect(after.status).toBe('review_required');
              expect(after.sent_at).toEqual(
                new Date('2026-11-02T01:00:00.000Z'),
              );
            } else {
              expect(after.status).toBe('sent');
              expect(after.sent_at).toEqual(at);
              expect(after.schedule_review_reason).toBe('audience_drift');
            }
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .markSendNeedsReview(
                new Types.ObjectId(),
                'send-old',
                'scheduler_error',
                1,
              ),
          ).rejects.toThrow();
        });
      });

      describe('markScheduleNeedsReview', () => {
        const mark = (
          id: Types.ObjectId,
          token = 'lease-1',
          count?: number,
          reason = 'audience_drift',
        ) =>
          h.port().markScheduleNeedsReview(id, token, reason as never, count);
        const LEASE_FIELDS = [
          'schedule_lease_token',
          'schedule_lease_expires_at',
        ];

        it('marks a leased scheduled campaign: sets the status, the reason and the given count, removes the lease, leaves the rest, answers applied', async () => {
          const { id, before } = await storeFull();
          await expect(mark(id, 'lease-1', 5, 'audience_drift')).resolves.toBe(
            'applied',
          );
          await expectChanged(
            id,
            before,
            {
              status: 'review_required',
              schedule_review_reason: 'audience_drift',
              schedule_actual_recipient_count: 5,
            },
            LEASE_FIELDS,
          );
        });

        it('writes a given count of 0 as 0', async () => {
          const { id } = await storeFull();
          await expect(mark(id, 'lease-1', 0)).resolves.toBe('applied');
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.schedule_actual_recipient_count).toBe(0);
        });

        it('with no count given, leaves the stored schedule_actual_recipient_count as it was', async () => {
          const { id, before } = await storeFull();
          await expect(
            mark(id, 'lease-1', undefined, 'missing_approval'),
          ).resolves.toBe('applied');
          await expectChanged(
            id,
            before,
            {
              status: 'review_required',
              schedule_review_reason: 'missing_approval',
            },
            LEASE_FIELDS,
          );
          const after = (await h.stored(id)) as Record<string, unknown>;
          expect(after.schedule_actual_recipient_count).toBe(5);
        });

        it.each(['draft', 'review_required', 'sending', 'sent', 'cancelled'])(
          'answers lost and writes nothing from %s, even with the right lease token',
          async (status) => {
            const { id, before } = await storeFull({ status });
            await expect(mark(id)).resolves.toBe('lost');
            await expectUntouched(id, before);
          },
        );

        it('answers lost and writes nothing for a stale token, a campaign with no lease and an unknown id', async () => {
          const { id, before } = await storeFull();
          await expect(mark(id, 'lease-0')).resolves.toBe('lost');
          await expect(mark(id, '')).resolves.toBe('lost');
          await expectUntouched(id, before);
          const bare = new Types.ObjectId();
          const row = full(bare) as Record<string, unknown>;
          delete row.schedule_lease_token;
          delete row.schedule_lease_expires_at;
          await h.store(row as never);
          await expect(mark(bare)).resolves.toBe('lost');
          await expectUntouched(bare, row);
          await expect(mark(new Types.ObjectId())).resolves.toBe('lost');
        });

        it('twenty marks at once: exactly one is applied, the rest lost', async () => {
          const { id } = await storeFull();
          const answers = await Promise.all(
            Array.from({ length: 20 }, (_, n) => mark(id, 'lease-1', n)),
          );
          expect(answers.filter((one) => one === 'applied')).toHaveLength(1);
          expect(answers.filter((one) => one === 'lost')).toHaveLength(19);
        });

        it('a mark racing the claim of the same lease: exactly one wins, and the campaign is one whole state', async () => {
          for (let round = 0; round < 10; round += 1) {
            const { id } = await storeFull();
            const [marked, claimed] = await Promise.all([
              mark(id),
              h
                .port()
                .claimScheduledSend(id, 'lease-1', PIN, startOf() as never),
            ]);
            expect(
              [marked === 'applied', claimed !== null].filter(Boolean),
            ).toHaveLength(1);
            const after = (await h.stored(id)) as Record<string, unknown>;
            expect(after.status).toBe(
              marked === 'applied' ? 'review_required' : 'sending',
            );
            expect('schedule_lease_token' in after).toBe(false);
          }
        });

        it('throws on a database failure', async () => {
          await expect(
            h
              .brokenPort()
              .markScheduleNeedsReview(
                new Types.ObjectId(),
                'lease-1',
                'audience_drift',
              ),
          ).rejects.toThrow();
        });
      });
    });

    it('throws on a database failure, never an empty answer', async () => {
      await expect(
        h.brokenPort().listCopyByIds([new Types.ObjectId()]),
      ).rejects.toThrow();
    });
  });
}
