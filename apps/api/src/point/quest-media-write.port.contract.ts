import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  QuestMediaCommit,
  QuestMediaWriteCommandRow,
  QuestMediaWriteJournalEntry,
  QuestMediaWritePort,
} from './quest-media-write.port';

type Row = Record<string, unknown>;
type Operation = 'index' | 'read' | 'write';

export interface QuestMediaWriteContractHarness {
  port(): QuestMediaWritePort;
  brokenPort(): QuestMediaWritePort;
  refusal(operation: Operation): unknown;
  reset(): Promise<void>;
  seed(...rows: Row[]): Promise<void>;
  stored(): Promise<Row[]>;
  /** #6403 Part 12b-2: the quests collection. */
  seedQuests(...rows: Row[]): Promise<void>;
  storedQuests(): Promise<Row[]>;
  /** Runs `fn` once inside a transaction the caller opened, as the fence does. */
  transact<T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T>;
}

const attempt = {
  requestKey: 'quest-media:journal-contract',
  payloadHash: 'a'.repeat(64),
  attemptToken: 'attempt-1',
};
const role = 'banner_en';
const objectKey = 'quests/attempt-1/banner_en.png';
const oldLease = new Date('2099-01-01T00:00:00.000Z');
const lease = new Date('2099-01-01T00:02:00.000Z');
const priorError = 'upload was interrupted';
const lastError = 'upload was refused';
const confirmedAsset = { upload_state: 'confirmed' } as const;

function entry(
  changes: Partial<QuestMediaWriteJournalEntry> = {},
): QuestMediaWriteJournalEntry {
  return {
    request_key: attempt.requestKey,
    payload_hash: attempt.payloadHash,
    quest_id: new Types.ObjectId('64030c120000000000000001'),
    expected_revision: 2,
    status: 'uploading',
    attempt_token: attempt.attemptToken,
    attempts: 1,
    planned_assets: [
      {
        role,
        folder: 'quests',
        asset: {
          provider: 'r2',
          ownership: 'command-owned',
          owner_key: attempt.requestKey,
          owner_attempt_token: attempt.attemptToken,
          url: 'https://media.example/quests/attempt-1/banner_en.png',
          bucket: 'media',
          object_key: objectKey,
          sha256: 'b'.repeat(64),
          original_name: 'banner_en.png',
        },
        upload_state: 'planned',
      },
    ],
    lease_expires_at: oldLease,
    ...changes,
  };
}

const retry = entry({
  attempts: 2,
  attempt_token: 'attempt-2',
  lease_expires_at: lease,
  qa_marker: 'synthetic-qa-marker',
});
const otherKey = 'quest-media:another-command';
const planned = entry().planned_assets[0];
const otherRole = { ...planned, role: 'banner_th' };
const otherObject = {
  ...planned,
  asset: { ...planned.asset, object_key: 'other' },
};
const identityDecoys: Array<[string, Row]> = [
  ['request key', { request_key: otherKey }],
  ['payload hash', { payload_hash: 'c'.repeat(64) }],
  ['attempt token', { attempt_token: 'other-attempt' }],
];

// #6403 Part 12b-2: the quest commit, acceptance and recovery.
const questId = new Types.ObjectId('64030c120000000000000001');
const otherQuestId = new Types.ObjectId('64030c120000000000000002');
const futureStart = new Date('2099-06-01T05:00:00.000Z');
const pastStart = new Date('2000-06-01T05:00:00.000Z');
const frozenAt = new Date('2026-11-30T05:00:00.000Z');
const now = new Date('2026-12-05T05:00:00.000Z');
const cleanupDoneAt = new Date('2026-12-05T05:10:00.000Z');

function quest(changes: Row = {}): Row {
  return {
    _id: questId,
    name: 'Synthetic quest',
    description_en: 'Before the edit',
    campaign_revision: 2,
    config_revision: 4,
    start_date: futureStart,
    publication_status: 'draft',
    ...changes,
  };
}

function commit(changes: Partial<QuestMediaCommit> = {}): QuestMediaCommit {
  return {
    questId,
    expectedRevision: 2,
    expectedConfigRevision: 4,
    economicChange: false,
    taskV2EconomicChange: false,
    requireDraftPublication: false,
    requestKey: attempt.requestKey,
    attemptToken: attempt.attemptToken,
    questPatch: { name: 'Synthetic quest, edited' },
    assets: [{ role, asset: planned.asset }],
    ...changes,
  };
}

/** What a commit writes onto the quest, beside the patch. */
function mediaFields(revision: number): Row {
  return {
    media_command_key: attempt.requestKey,
    media_attempt_token: attempt.attemptToken,
    campaign_revision: revision,
    [role]: planned.asset.url,
    banner_assets: { [role]: planned.asset },
  };
}

const economic = commit({ economicChange: true });
const commitDecoys: Array<[string, QuestMediaCommit, Row]> = [
  ['campaign revision', commit(), { campaign_revision: 3 }],
  ['quest id', commit(), { _id: otherQuestId }],
  ['config revision', economic, { config_revision: 5 }],
  ['start date not after now', economic, { start_date: pastStart }],
  [
    'publication status',
    commit({ economicChange: true, requireDraftPublication: true }),
    { publication_status: 'published' },
  ],
  [
    'frozen task state',
    commit({ economicChange: true, taskV2EconomicChange: true }),
    { task_v2_state_frozen_at: frozenAt },
  ],
];

/** Each branch of the commit's `$or` clauses, matched only through it. */
const commitBranches: Array<[string, QuestMediaCommit, Row]> = [
  [
    'campaign revision 0',
    commit({ expectedRevision: 0 }),
    { campaign_revision: 0 },
  ],
  [
    'campaign revision absent',
    commit({ expectedRevision: 0 }),
    { campaign_revision: undefined },
  ],
  [
    'config revision 0',
    commit({ economicChange: true, expectedConfigRevision: 0 }),
    { config_revision: 0 },
  ],
  [
    'config revision absent',
    commit({ economicChange: true, expectedConfigRevision: 0 }),
    { config_revision: undefined },
  ],
  [
    'task state never frozen',
    commit({ economicChange: true, taskV2EconomicChange: true }),
    { task_v2_state_frozen_at: undefined },
  ],
  [
    'task state frozen at null',
    commit({ economicChange: true, taskV2EconomicChange: true }),
    { task_v2_state_frozen_at: null },
  ],
];

function withoutUndefined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

const committedCommand = {
  ...entry({ status: 'committed', committed_revision: 3 }),
  quest_id: questId,
} as QuestMediaWriteCommandRow;
const acceptedQuestRow = quest({
  campaign_revision: 3,
  media_command_key: attempt.requestKey,
  media_attempt_token: attempt.attemptToken,
});

function idAt(n: number): Types.ObjectId {
  return new Types.ObjectId(
    `64030c12000000000000${String(n).padStart(4, '0')}`,
  );
}

function command(n: number, changes: Row): Row {
  return {
    ...entry({ request_key: `quest-media:recovery-${n}` }),
    _id: idAt(n),
    ...changes,
  };
}

const superseded = [planned.asset];

export function describeQuestMediaWritePortContract(
  name: string,
  harness: () => QuestMediaWriteContractHarness,
): void {
  describe(`QuestMediaWritePort contract: ${name}`, () => {
    let h: QuestMediaWriteContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('builds the request-key fence before racing two inserts', async () => {
      const port = h.port();
      await port.ensureIndexes();
      const rival = entry({ attempt_token: 'rival-attempt' });
      const outcomes = await Promise.all([
        port.insertCommand(entry()),
        port.insertCommand(rival),
      ]);
      expect([...outcomes].sort()).toEqual(['duplicate', 'inserted']);
      const winner = outcomes[0] === 'inserted' ? entry() : rival;
      expect(await h.stored()).toEqual([expect.objectContaining(winner)]);
    });

    it('returns the plain command for the requested key beside a different command', async () => {
      await h.seed(entry({ request_key: otherKey }), entry());
      const lookup = h.port().commandByRequestKey(attempt.requestKey);
      await expect(lookup).resolves.not.toBeNull();
      const found = await lookup;
      expectPlainRow(found);
      expect(found).toMatchObject(entry());
    });

    it('returns null when polling for a missing key beside an existing command', async () => {
      await h.seed(entry({ request_key: otherKey }));
      await expect(
        h.port().commandByRequestKey(attempt.requestKey),
      ).resolves.toBeNull();
    });

    it('replaces the failed attempt with the supplied retry and retains the row identity', async () => {
      await h.seed({ ...entry({ status: 'failed' }), last_error: priorError });
      const [before] = await h.stored();
      await expect(h.port().retryFailedCommand(attempt, retry)).resolves.toBe(
        'replaced',
      );
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          ...retry,
          _id: before._id,
          last_error: priorError,
        }),
      ]);
    });

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status', { status: 'committed' }],
    ])('retry loses on a different %s', async (_label, changes) => {
      await h.seed({ ...entry({ status: 'failed' }), ...changes });
      const before = await h.stored();
      await expect(h.port().retryFailedCommand(attempt, retry)).resolves.toBe(
        'lost',
      );
      expect(await h.stored()).toEqual(before);
    });

    it('confirms only the identified planned upload and extends the lease', async () => {
      await h.seed(entry({ planned_assets: [otherObject, planned] }));
      await expect(
        h.port().confirmUpload(attempt, role, objectKey, lease),
      ).resolves.toBe('confirmed');
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          status: 'uploading',
          lease_expires_at: lease,
          planned_assets: [otherObject, { ...planned, ...confirmedAsset }],
        }),
      ]);
    });

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status', { status: 'committing' }],
      ['role', { planned_assets: [otherRole] }],
      ['object key', { planned_assets: [otherObject] }],
      ['upload state', { planned_assets: [{ ...planned, ...confirmedAsset }] }],
      [
        'matched fields on separate assets',
        { planned_assets: [otherRole, otherObject] },
      ],
    ])('confirmation loses on %s', async (_label, changes) => {
      await h.seed({ ...entry(), ...changes });
      const before = await h.stored();
      await expect(
        h.port().confirmUpload(attempt, role, objectKey, lease),
      ).resolves.toBe('lost');
      expect(await h.stored()).toEqual(before);
    });

    it.each([
      ['confirmed assets', [{ ...planned, ...confirmedAsset }]],
      ['an empty asset list', []],
      ['no stored asset list', undefined],
    ])(
      'begins committing with %s and extends the lease',
      async (_label, assets) => {
        const { planned_assets: _planned, ...row } = entry();
        await h.seed(
          assets === undefined ? row : { ...row, planned_assets: assets },
        );
        await expect(h.port().beginCommit(attempt, lease)).resolves.toBe(
          'committing',
        );
        expect(await h.stored()).toEqual([
          expect.objectContaining({
            status: 'committing',
            lease_expires_at: lease,
          }),
        ]);
      },
    );

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status', { status: 'committed' }],
      [
        'a planned asset among confirmed assets',
        { planned_assets: [{ ...planned, ...confirmedAsset }, planned] },
      ],
    ])('committing loses on %s', async (_label, changes) => {
      await h.seed({ ...entry({ planned_assets: [] }), ...changes });
      const before = await h.stored();
      await expect(h.port().beginCommit(attempt, lease)).resolves.toBe('lost');
      expect(await h.stored()).toEqual(before);
    });

    it.each(['uploading', 'committing', 'compensating'] as const)(
      'starts or renews compensation from %s with its lease and error',
      async (status) => {
        await h.seed(entry({ status }));
        await expect(
          h.port().beginCompensation(attempt, lease, lastError),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual([
          expect.objectContaining({
            status: 'compensating',
            last_error: lastError,
            lease_expires_at: lease,
          }),
        ]);
      },
    );

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status committed', { status: 'committed' }],
      ['status failed', { status: 'failed' }],
    ])('compensation leaves the row alone on %s', async (_label, changes) => {
      await h.seed({ ...entry(), ...changes });
      const before = await h.stored();
      await expect(
        h.port().beginCompensation(attempt, lease, lastError),
      ).resolves.toBeUndefined();
      expect(await h.stored()).toEqual(before);
    });

    it('marks the compensating attempt failed and removes its lease', async () => {
      await h.seed({
        ...entry({ status: 'compensating' }),
        last_error: priorError,
      });
      await expect(
        h.port().markFailed(attempt, lastError),
      ).resolves.toBeUndefined();
      const [row] = await h.stored();
      expect(row).toMatchObject({ status: 'failed', last_error: lastError });
      expect(row).not.toHaveProperty('lease_expires_at');
    });

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status', { status: 'uploading' }],
    ])(
      'mark failed leaves the row alone on a different %s',
      async (_label, changes) => {
        await h.seed({ ...entry({ status: 'compensating' }), ...changes });
        const before = await h.stored();
        await expect(
          h.port().markFailed(attempt, lastError),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual(before);
      },
    );

    it('reads the stored quest on the primary as a plain row beside another quest', async () => {
      await h.seedQuests(quest({ _id: otherQuestId, name: 'Other' }), quest());
      const found = await h.port().currentQuest(questId);
      expectPlainRow(found);
      expect(found).toMatchObject(quest());
    });

    it('answers null for a missing quest beside another quest', async () => {
      await h.seedQuests(quest({ _id: otherQuestId }));
      await expect(h.port().currentQuest(questId)).resolves.toBeNull();
    });

    it('creates a missing quest at revision 0 with the patch, the media fields and the schema defaults', async () => {
      await h.seedQuests(quest({ _id: otherQuestId }));
      const saved = await h
        .port()
        .commitQuestMedia(
          commit({ expectedRevision: 0, qaMarker: 'synthetic-qa-marker' }),
          null,
        );
      expectPlainRow(saved);
      const expected = {
        _id: questId,
        name: 'Synthetic quest, edited',
        qa_marker: 'synthetic-qa-marker',
        ...mediaFields(1),
        config_revision: 0,
        timezone: 'Asia/Bangkok',
      };
      expect(saved).toMatchObject(expected);
      const stored = (await h.storedQuests()).find(
        (row) => String(row._id) === String(questId),
      );
      expect(stored).toMatchObject(expected);
      expect(stored).toHaveProperty('createdAt');
    });

    it('updates the quest at its campaign revision and keeps every field outside the patch', async () => {
      await h.seedQuests(quest({ _id: otherQuestId }), quest());
      const saved = await h.port().commitQuestMedia(commit(), null);
      expectPlainRow(saved);
      const expected = {
        ...quest(),
        name: 'Synthetic quest, edited',
        ...mediaFields(3),
        config_revision: 4,
      };
      expect(saved).toMatchObject(expected);
      expect(saved).not.toHaveProperty('qa_marker');
      expect(await h.storedQuests()).toMatchObject([
        quest({ _id: otherQuestId }),
        expected,
      ]);
    });

    it('moves config_revision by one on an economic change', async () => {
      await h.seedQuests(quest());
      const saved = await h.port().commitQuestMedia(economic, null);
      expect(saved).toMatchObject({ campaign_revision: 3, config_revision: 5 });
      expect(await h.storedQuests()).toEqual([
        expect.objectContaining({ campaign_revision: 3, config_revision: 5 }),
      ]);
    });

    it.each(commitBranches)(
      'commits through the clause branch %s',
      async (_label, input, changes) => {
        await h.seedQuests(withoutUndefined(quest(changes)));
        const saved = await h.port().commitQuestMedia(input, null);
        expect(saved).toMatchObject({
          _id: questId,
          media_attempt_token: attempt.attemptToken,
        });
      },
    );

    it.each(commitDecoys)(
      'answers stale and writes nothing on a different %s',
      async (_label, input, changes) => {
        await h.seedQuests(quest(changes));
        const before = await h.storedQuests();
        await expect(h.port().commitQuestMedia(input, null)).resolves.toBe(
          'stale',
        );
        expect(await h.storedQuests()).toEqual(before);
      },
    );

    it('answers stale and creates no second quest when the quest no longer matches revision 0', async () => {
      await h.seedQuests(quest({ campaign_revision: 1 }));
      const before = await h.storedQuests();
      await expect(
        h.port().commitQuestMedia(commit({ expectedRevision: 0 }), null),
      ).resolves.toBe('stale');
      expect(await h.storedQuests()).toEqual(before);
    });

    it('writes through the caller transaction token', async () => {
      await h.seedQuests(quest());
      const saved = await h.transact((tx) =>
        h.port().commitQuestMedia(economic, tx),
      );
      expect(saved).toMatchObject({ campaign_revision: 3, config_revision: 5 });
      expect(await h.storedQuests()).toMatchObject([mediaFields(3)]);
    });

    it('rolls the quest commit back when the caller transaction fails after it', async () => {
      await h.seedQuests(quest());
      const before = await h.storedQuests();
      const failure = new Error('the caller failed after the commit');
      let saved: unknown;
      const outcome = await h
        .transact(async (tx) => {
          saved = await h.port().commitQuestMedia(economic, tx);
          throw failure;
        })
        .catch((error: unknown) => error);
      expect([outcome, saved]).toEqual([
        failure,
        expect.objectContaining({ campaign_revision: 3 }),
      ]);
      expect(await h.storedQuests()).toEqual(before);
    });

    it('inside a transaction, a unique-key refusal throws DuplicateKeyError on the one run and writes nothing', async () => {
      await h.seedQuests(quest({ campaign_revision: 1 }));
      const before = await h.storedQuests();
      let runs = 0;
      const outcome = await h
        .transact((tx) => {
          runs += 1;
          return h.port().commitQuestMedia(commit({ expectedRevision: 0 }), tx);
        })
        .catch((error: unknown) => error);
      expect(outcome).toBeInstanceOf(DuplicateKeyError);
      expect(runs).toBe(1);
      expect(await h.storedQuests()).toEqual(before);
    });

    it('reads the quest the attempt wrote at its committed revision, on the primary, as a plain row', async () => {
      await h.seedQuests(quest({ _id: otherQuestId }), acceptedQuestRow);
      const found = await h.port().acceptedQuest(committedCommand);
      expectPlainRow(found);
      expect(found).toMatchObject(acceptedQuestRow);
    });

    it('without a committed revision, reads the quest the attempt wrote at any revision', async () => {
      await h.seedQuests(acceptedQuestRow);
      const { committed_revision: _revision, ...uncommitted } =
        committedCommand;
      await expect(
        h.port().acceptedQuest({ ...uncommitted, status: 'committing' }),
      ).resolves.toMatchObject(acceptedQuestRow);
    });

    it.each<[string, Row]>([
      ['quest id', { _id: otherQuestId }],
      ['request key', { media_command_key: otherKey }],
      ['attempt token', { media_attempt_token: 'other-attempt' }],
      ['committed revision', { campaign_revision: 4 }],
    ])(
      'answers no accepted quest on a different %s',
      async (_label, changes) => {
        await h.seedQuests({ ...acceptedQuestRow, ...changes });
        await expect(
          h.port().acceptedQuest(committedCommand),
        ).resolves.toBeNull();
      },
    );

    it('marks the attempt committed at the revision and drops its lease and error', async () => {
      await h.seed({
        ...entry({ status: 'committing' }),
        last_error: priorError,
      });
      await expect(h.port().markCommitted(attempt, 3)).resolves.toBeUndefined();
      const [row] = await h.stored();
      expect(row).toMatchObject({ status: 'committed', committed_revision: 3 });
      expect(row).not.toHaveProperty('lease_expires_at');
      expect(row).not.toHaveProperty('last_error');
    });

    it.each(identityDecoys)(
      'mark committed leaves the row alone on a different %s',
      async (_label, changes) => {
        await h.seed({ ...entry({ status: 'committing' }), ...changes });
        const before = await h.stored();
        await expect(
          h.port().markCommitted(attempt, 3),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual(before);
      },
    );

    it('stamps the replacement clean-up of a committed attempt', async () => {
      await h.seed(entry({ status: 'committed', committed_revision: 3 }));
      await expect(
        h.port().recordReplacementCleanupDone(attempt, cleanupDoneAt),
      ).resolves.toBeUndefined();
      expect(await h.stored()).toEqual([
        expect.objectContaining({
          status: 'committed',
          replacement_cleanup_completed_at: cleanupDoneAt,
        }),
      ]);
    });

    it.each<[string, Row]>([
      ...identityDecoys,
      ['status', { status: 'committing' }],
    ])(
      'the clean-up stamp leaves the row alone on a different %s',
      async (_label, changes) => {
        await h.seed({ ...entry({ status: 'committed' }), ...changes });
        const before = await h.stored();
        await expect(
          h.port().recordReplacementCleanupDone(attempt, cleanupDoneAt),
        ).resolves.toBeUndefined();
        expect(await h.stored()).toEqual(before);
      },
    );

    it('reads unfinished attempts whose lease passed or is absent, on the primary, in _id order', async () => {
      const passed = new Date(now.getTime() - 1);
      const later = new Date(now.getTime() + 1);
      const { lease_expires_at: _lease, ...leaseless } = entry();
      await h.seed(
        command(6, { status: 'compensating', lease_expires_at: now }),
        command(1, { status: 'uploading', lease_expires_at: passed }),
        {
          ...leaseless,
          _id: idAt(4),
          request_key: 'quest-media:recovery-4',
          status: 'committing',
        },
        command(2, { status: 'uploading', lease_expires_at: later }),
        command(3, { status: 'committed', lease_expires_at: passed }),
        command(5, { status: 'failed', lease_expires_at: passed }),
      );
      const found = await h.port().expiredCommands(now, 100);
      found.forEach(expectPlainRow);
      expect(found.map((row) => String((row as Row)._id))).toEqual(
        [idAt(1), idAt(4), idAt(6)].map(String),
      );
    });

    it('reads at most the limit of expired attempts', async () => {
      await h.seed(
        command(3, { lease_expires_at: pastStart }),
        command(1, { lease_expires_at: pastStart }),
        command(2, { lease_expires_at: pastStart }),
      );
      const found = await h.port().expiredCommands(now, 2);
      expect(found.map((row) => String((row as Row)._id))).toEqual(
        [idAt(1), idAt(2)].map(String),
      );
    });

    it('reads committed attempts with superseded assets and no clean-up stamp, on the primary, in _id order', async () => {
      const committed = { status: 'committed', committed_revision: 3 };
      await h.seed(
        command(5, { ...committed, superseded_assets: superseded }),
        command(1, { ...committed, superseded_assets: superseded }),
        command(2, { ...committed, superseded_assets: [] }),
        command(3, committed),
        command(4, {
          ...committed,
          superseded_assets: superseded,
          replacement_cleanup_completed_at: cleanupDoneAt,
        }),
        command(6, { status: 'failed', superseded_assets: superseded }),
      );
      const found = await h.port().commandsAwaitingReplacementCleanup(100);
      found.forEach(expectPlainRow);
      expect(found.map((row) => String((row as Row)._id))).toEqual(
        [idAt(1), idAt(5)].map(String),
      );
    });

    it('reads at most the limit of attempts awaiting replacement clean-up', async () => {
      const awaiting = {
        status: 'committed',
        committed_revision: 3,
        superseded_assets: superseded,
      };
      await h.seed(
        command(3, awaiting),
        command(1, awaiting),
        command(2, awaiting),
      );
      const found = await h.port().commandsAwaitingReplacementCleanup(2);
      expect(found.map((row) => String((row as Row)._id))).toEqual(
        [idAt(1), idAt(2)].map(String),
      );
    });

    const refusals: Array<
      [
        keyof QuestMediaWritePort,
        Operation,
        (port: QuestMediaWritePort) => Promise<unknown>,
      ]
    > = [
      ['ensureIndexes', 'index', (port) => port.ensureIndexes()],
      [
        'commandByRequestKey',
        'read',
        (port) => port.commandByRequestKey(attempt.requestKey),
      ],
      ['insertCommand', 'write', (port) => port.insertCommand(entry())],
      [
        'retryFailedCommand',
        'write',
        (port) => port.retryFailedCommand(attempt, retry),
      ],
      [
        'confirmUpload',
        'write',
        (port) => port.confirmUpload(attempt, role, objectKey, lease),
      ],
      ['beginCommit', 'write', (port) => port.beginCommit(attempt, lease)],
      [
        'beginCompensation',
        'write',
        (port) => port.beginCompensation(attempt, lease, lastError),
      ],
      ['markFailed', 'write', (port) => port.markFailed(attempt, lastError)],
      ['currentQuest', 'read', (port) => port.currentQuest(questId)],
      [
        'commitQuestMedia',
        'write',
        (port) => port.commitQuestMedia(commit(), null),
      ],
      ['acceptedQuest', 'read', (port) => port.acceptedQuest(committedCommand)],
      ['markCommitted', 'write', (port) => port.markCommitted(attempt, 3)],
      [
        'recordReplacementCleanupDone',
        'write',
        (port) => port.recordReplacementCleanupDone(attempt, cleanupDoneAt),
      ],
      ['expiredCommands', 'read', (port) => port.expiredCommands(now, 100)],
      [
        'commandsAwaitingReplacementCleanup',
        'read',
        (port) => port.commandsAwaitingReplacementCleanup(100),
      ],
    ];
    it.each(refusals)(
      '%s propagates the store refusal',
      async (_method, operation, run) => {
        await expect(run(h.brokenPort())).rejects.toMatchObject(
          h.refusal(operation) as object,
        );
      },
    );
  });
}
