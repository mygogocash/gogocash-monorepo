import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { MongoConversionIngestAdapter } from 'src/involve/conversion-ingest.mongo.adapter';
import type { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';

import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #5185 (founder decision, 7 Nov 2026): the conversion table's reviewed
 * Release (`POST /admin/release-quarantined-conversion`) waits until the
 * click proof can be read, as the held preview does (#5733). Before it
 * releases, it reads the row's click-proof shop the preview's way (the
 * member the row names, its offer, network and merchant). When that read
 * fails for a row that names a member, it refuses as `click_proof_unread`,
 * logs the refusal in Platform activity and releases nothing. The held
 * decide, whose preview already read the proof, tells it so and is not read
 * again.
 *
 * The ingest's release runs for real here, on fake models; the real-Mongo
 * twin is `release-quarantined-click-proof.mongo.spec.ts`.
 */
const MEMBER = '65f1a2b3c4d5e6f708192a3b';
const ACTOR = { id: 'admin-1', label: 'ops@gogocash.co' };
const NOTE = 'Matched the order in the partner export';

const HELD = {
  conversion_id: '4242',
  conversion_status: 'quarantined',
  flag_reason: 'unmatched_attribution',
  flagged: true,
  offer_id: 10,
  merchant_id: 77,
  user_id: MEMBER,
  market: 'TH',
  raw: { original_conversion_status: 'approved' },
};

function build(row: Record<string, unknown> = HELD) {
  const conversionModel = {
    findOne: jest.fn(() => ({
      lean: () => {
        const result = Promise.resolve(row);
        return Object.assign(result, { exec: () => Promise.resolve(row) });
      },
    })),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const lifecycle = {
    ingest: jest.fn().mockResolvedValue({ outcome: 'applied' }),
  };
  const memberModel = { findById: jest.fn() };
  const ingest = new ConversionIngestService(
    conversionModel as never,
    { findOne: jest.fn() } as never,
    new MongoConversionIngestAdapter(
      { findOne: jest.fn() } as never,
      { find: jest.fn(), findOne: jest.fn() } as never,
      conversionModel as never,
      undefined as never,
      undefined as never,
      memberModel as never,
    ),
    memberModel as never,
    lifecycle as unknown as QuestConversionLifecycleService,
  );
  const issuedMintIds = jest
    .spyOn(ingest, 'issuedMintIds')
    .mockResolvedValue(['link-1']);
  const earliestIssuedMintAt = jest
    .spyOn(ingest, 'earliestIssuedMintAt')
    .mockResolvedValue(new Date('2026-11-01T00:00:00.000Z'));
  const adminActivity = {
    append: jest.fn().mockResolvedValue(undefined),
    appendRequired: jest.fn().mockResolvedValue(undefined),
  };
  const logger = { warn: jest.fn(), log: jest.fn(), error: jest.fn() };
  const service = Object.create(AdminService.prototype) as AdminService;
  Object.assign(service as unknown as Record<string, unknown>, {
    conversionModel,
    conversionIngest: ingest,
    adminActivity,
    logger,
  });
  return {
    service,
    lifecycle,
    conversionModel,
    issuedMintIds,
    earliestIssuedMintAt,
    adminActivity,
    logger,
  };
}

const release = (
  ctx: ReturnType<typeof build>,
  ...extra: unknown[]
): Promise<Record<string, unknown>> =>
  (
    ctx.service.releaseQuarantinedConversion as unknown as (
      ...args: unknown[]
    ) => Promise<Record<string, unknown>>
  )({ conversion_id: '4242', note: NOTE }, ACTOR, HQ_ACCESS, ...extra);

describe('POST /admin/release-quarantined-conversion waits for a readable click proof (#5185)', () => {
  it('a failed shop read on a row that names a member: refused as click_proof_unread, logged in Platform activity, nothing released', async () => {
    const ctx = build();
    ctx.issuedMintIds.mockRejectedValueOnce(
      new Error('deeplinks read timed out'),
    );

    await expect(release(ctx)).resolves.toEqual({
      released: false,
      reason: 'click_proof_unread',
    });
    expect(ctx.lifecycle.ingest).not.toHaveBeenCalled();
    expect(ctx.conversionModel.updateOne).not.toHaveBeenCalled();
    expect(ctx.adminActivity.appendRequired).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append).toHaveBeenCalledWith({
      actor_type: 'admin',
      actor_id: ACTOR.id,
      actor_label: ACTOR.label,
      action: 'conversion.quarantine_release_refused',
      entity_type: 'conversion',
      entity_id: '4242',
      summary: 'Release refused for held conversion 4242: click_proof_unread',
      metadata: {
        conversion_id: '4242',
        flag_reason: 'unmatched_attribution',
        refusal: 'click_proof_unread',
        note: NOTE,
      },
    });
    // One line, by conversion id only: the member stays out of the log.
    const lines = ctx.logger.warn.mock.calls.map(([line]) => String(line));
    expect(lines).toEqual([
      'held_click_proof_read_failed conversion_id=4242 rows=1 error=deeplinks read timed out',
    ]);
    expect(lines.join('\n')).not.toContain(MEMBER);
  });

  it('a failed first-link read is a failed shop read too', async () => {
    const ctx = build();
    ctx.earliestIssuedMintAt.mockRejectedValueOnce(new Error('timeout'));

    await expect(release(ctx)).resolves.toEqual({
      released: false,
      reason: 'click_proof_unread',
    });
    expect(ctx.lifecycle.ingest).not.toHaveBeenCalled();
  });

  it("reads the preview's shop: the member the row names, its offer, network and merchant", async () => {
    const ctx = build();

    await expect(release(ctx)).resolves.toEqual({
      released: true,
      conversion_id: '4242',
      restored_status: 'approved',
    });
    expect(ctx.issuedMintIds).toHaveBeenCalledWith(MEMBER, 10, 'involve', 77);
    expect(ctx.earliestIssuedMintAt).toHaveBeenCalledWith(
      MEMBER,
      10,
      'involve',
      77,
    );
    expect(ctx.lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
    expect(ctx.logger.warn).not.toHaveBeenCalled();
  });

  it("names the member as the preview does: the aff_sub1 tag when user_id is absent, in lower case, and the row's own network", async () => {
    const ctx = build({
      ...HELD,
      user_id: undefined,
      aff_sub1: `user_id:${MEMBER.toUpperCase()}`,
      source: 'optimise',
    });
    ctx.issuedMintIds.mockRejectedValueOnce(new Error('timeout'));

    await expect(release(ctx)).resolves.toMatchObject({
      released: false,
      reason: 'click_proof_unread',
    });
    expect(ctx.issuedMintIds).toHaveBeenCalledWith(MEMBER, 10, 'optimise', 77);
  });

  it.each([
    ['names no member', { user_id: undefined, aff_sub1: undefined }],
    ['names something that is not a member id', { user_id: 'guest-42' }],
    ['names no offer', { offer_id: undefined }],
  ])(
    'a row that %s has no click proof to read: no shop read, and the release goes ahead',
    async (_label, patch) => {
      const ctx = build({ ...HELD, ...patch });
      ctx.issuedMintIds.mockRejectedValue(new Error('must not be read'));
      ctx.earliestIssuedMintAt.mockRejectedValue(new Error('must not be read'));

      await expect(release(ctx)).resolves.toMatchObject({ released: true });
      expect(ctx.issuedMintIds).not.toHaveBeenCalled();
      expect(ctx.earliestIssuedMintAt).not.toHaveBeenCalled();
    },
  );

  it('a refusal of the row itself answers first: an already released row says so, with no shop read and no refusal entry', async () => {
    const ctx = build({
      ...HELD,
      conversion_status: 'approved',
      hold_release: {
        at: new Date('2026-11-06T00:00:00.000Z'),
        by: 'ops',
        reason: 'unmatched_attribution',
      },
    });
    ctx.issuedMintIds.mockRejectedValue(new Error('timeout'));

    await expect(release(ctx)).resolves.toEqual({
      released: false,
      reason: 'already_released',
      original_status: 'approved',
    });
    expect(ctx.issuedMintIds).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
  });

  it('the held decide, whose preview read the click proof, is not read again: its release is unchanged', async () => {
    const ctx = build();
    ctx.issuedMintIds.mockRejectedValue(new Error('timeout'));

    await expect(
      release(
        ctx,
        { source: 'admin_money_operations' },
        { clickProofReadByPreview: true },
      ),
    ).resolves.toMatchObject({ released: true });
    expect(ctx.issuedMintIds).not.toHaveBeenCalled();
    expect(ctx.adminActivity.append).not.toHaveBeenCalled();
  });

  it('a re-read that works releases once, with the release audit committed with it', async () => {
    const ctx = build();
    ctx.issuedMintIds.mockRejectedValueOnce(new Error('timeout'));

    await expect(release(ctx)).resolves.toMatchObject({
      reason: 'click_proof_unread',
    });
    await expect(release(ctx)).resolves.toMatchObject({ released: true });
    expect(ctx.lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(ctx.lifecycle.ingest).toHaveBeenCalledWith(
      expect.objectContaining({ conversion_status: 'approved' }),
      expect.objectContaining({
        afterApplyInTransaction: expect.any(Function),
      }),
    );
  });
});
