import { Types } from 'mongoose';

import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';

import type {
  QuestMediaCleanupPort,
  QuestMediaCleanupRow,
} from './quest-media-cleanup.port';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';

// The claim and the first-delete mark each take two Date arguments side by
// side. The port types cannot tell them apart, so a service that swapped them
// would compile. These cases pin each value at the port boundary (N4 of the
// #7392 review, S01 and S02 of its first pass). They live in their own spec
// because the original service spec is founder-locked to construction edits.

const START = new Date('2026-07-17T00:00:00.000Z');
const ONE_MINUTE_MS = 60_000;

function ownedAsset(): CommandOwnedStoredMediaAsset {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: 'quest-media:source-command',
    owner_attempt_token: 'source-attempt',
    url: 'https://media.example/quests/source-attempt/banner.png',
    bucket: 'media',
    object_key: 'quests/source-attempt/banner.png',
    sha256: 'a'.repeat(64),
    original_name: 'banner.png',
    content_type: 'image/png',
  };
}

function pendingRow(
  reason: QuestMediaCleanupRow['reason'],
): QuestMediaCleanupRow {
  return {
    _id: new Types.ObjectId(),
    quest_id: new Types.ObjectId(),
    cleanup_key: 'quest-media:cleanup-dates',
    replacement_revision: 1,
    reason,
    asset: ownedAsset(),
    status: 'pending',
  } as unknown as QuestMediaCleanupRow;
}

function build(row: QuestMediaCleanupRow) {
  const store = {
    pendingTombstones: jest.fn().mockResolvedValue([row]),
    claimTombstone: jest.fn().mockResolvedValue(row),
    ownerCommandHolds: jest.fn().mockResolvedValue(true),
    questStillReferences: jest.fn().mockResolvedValue(false),
    markFirstDeleteDone: jest.fn().mockResolvedValue(undefined),
    markTombstoneDeleted: jest.fn().mockResolvedValue(undefined),
    releaseTombstone: jest.fn().mockResolvedValue(undefined),
  };
  const media = {
    deleteCommandOwnedStrict: jest.fn().mockResolvedValue(undefined),
    verifyCommandOwnedAbsentStrict: jest.fn().mockResolvedValue(undefined),
  };
  const service = new QuestMediaCleanupService(
    store as unknown as QuestMediaCleanupPort,
    media as never,
  );
  return { store, service };
}

describe('QuestMediaCleanupService Date arguments', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(START);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('claims at the clock now and leases one minute past it, not the other way round', async () => {
    const row = pendingRow('replaced-after-commit');
    const { store, service } = build(row);

    await service.runForKey(row.cleanup_key);

    expect(store.claimTombstone).toHaveBeenCalledTimes(1);
    const [id, , now, leaseUntil] = store.claimTombstone.mock.calls[0] as [
      Types.ObjectId,
      string,
      Date,
      Date,
    ];
    expect(id).toBe(row._id);
    expect(now).toEqual(START);
    expect(leaseUntil).toEqual(new Date(START.getTime() + ONE_MINUTE_MS));
  });

  it('marks the first delete done now and confirms one minute later, not the other way round', async () => {
    const row = pendingRow('precommit-failure');
    const { store, service } = build(row);

    await service.runForKey(row.cleanup_key);

    expect(store.markFirstDeleteDone).toHaveBeenCalledTimes(1);
    const [id, , doneAt, confirmAfter] = store.markFirstDeleteDone.mock
      .calls[0] as [Types.ObjectId, string, Date, Date];
    expect(id).toBe(row._id);
    expect(doneAt).toEqual(START);
    expect(confirmAfter).toEqual(new Date(START.getTime() + ONE_MINUTE_MS));
  });
});
