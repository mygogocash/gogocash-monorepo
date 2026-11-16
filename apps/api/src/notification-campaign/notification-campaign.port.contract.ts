import { randomUUID } from 'node:crypto';

import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { NotificationCampaignPort } from './notification-campaign.port';

/**
 * The contract every `NotificationCampaignPort` adapter keeps (#6400 Parts 7,
 * 9, 19 and 21). The MongoDB adapter runs it now; a later adapter runs the same
 * suite. Part 19 adds what `CampaignOutboxConsumerService` did on the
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

    it('throws on a database failure, never an empty answer', async () => {
      await expect(
        h.brokenPort().listCopyByIds([new Types.ObjectId()]),
      ).rejects.toThrow();
    });
  });
}
