import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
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
