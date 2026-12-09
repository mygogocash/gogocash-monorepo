import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  QuestMediaQaCommandFence,
  QuestMediaQaIntents,
  QuestMediaQaPort,
  QuestMediaQaQuest,
} from './quest-media-qa.port';

/**
 * The contract every `QuestMediaQaPort` adapter keeps (#6403 Part 12c). The
 * MongoDB adapter runs it on a real replica set
 * (`quest-media-qa.port.contract.mongo.spec.ts`) and over collection
 * stand-ins in CI (`quest-media-qa.port.contract.fake.spec.ts`).
 *
 * Every predicate of a filter has a decoy row that meets every other
 * predicate, stored before the row that meets them all, so a dropped
 * predicate reads, changes or counts the decoy. Every `$or` branch has a row
 * that matches only through it. A filter on `_id` cannot hold two rows of
 * one id, so its decoys are seeded one at a time. A command is unique by its
 * request key in the real store, so a seed never holds two commands of one
 * request key: a decoy that meets the request-key predicate is seeded alone,
 * and a filter without that predicate gives each decoy a key of its own. Rows
 * are seeded with fixed ids. A store failure rejects with the store's own
 * error, which is not the unbuilt-port sentinel, so the red run, which
 * points the port at a stub that throws it, fails on the assertion. Data is
 * synthetic.
 */
const UNBUILT_QUEST_MEDIA_QA_PORT = 'quest media QA port is not built';

type Row = Record<string, unknown>;
type Operation = 'read' | 'write';

export interface QuestMediaQaContractHarness {
  port(): QuestMediaQaPort;
  /** A port over stores whose every read fails and every write is refused. */
  brokenPort(): QuestMediaQaPort;
  /** What the broken store's refusal of one kind of operation looks like. */
  refusal(operation: Operation): unknown;
  reset(): Promise<void>;
  /** Rows written outside the port, as given. */
  seed(rows: {
    commands?: Row[];
    quests?: Row[];
    tombstones?: Row[];
  }): Promise<void>;
  /** Every row as stored, read outside the port, each list in `_id` order. */
  stored(): Promise<{ commands: Row[]; quests: Row[]; tombstones: Row[] }>;
}

const QUEST = new Types.ObjectId('64030c12c300000000000001');
const OTHER_QUEST = new Types.ObjectId('64030c12c300000000000002');
// The dot and the plus are pattern characters: a clean-up key built from
// them must be read literally.
const KEY = 'quest-media:qa.contract+key';
const OTHER_KEY = 'quest-media:qa-contract-other-key';
const MARKER = 'quest-media-qa:contract-marker';
const ATTEMPT = 'qa-attempt-1';
const NONCE_HASH = 'd'.repeat(64);
const CLEANUP_KEY = `qa-cleanup:${KEY}:${ATTEMPT}`;
const AT = new Date('2026-12-05T05:00:00.000Z');

function commandId(serial: number) {
  return new Types.ObjectId(
    `64030c12c1000000000000${String(serial).padStart(2, '0')}`,
  );
}

function tombstoneId(serial: number) {
  return new Types.ObjectId(
    `64030c12c2000000000000${String(serial).padStart(2, '0')}`,
  );
}

function asset(serial: number) {
  return {
    provider: 'r2',
    ownership: 'command-owned',
    owner_key: KEY,
    owner_attempt_token: ATTEMPT,
    url: `https://media.example/quests/${ATTEMPT}/object-${serial}.png`,
    bucket: 'media',
    object_key: `quests/${ATTEMPT}/object-${serial}.png`,
    sha256: 'c'.repeat(64),
    original_name: `object-${serial}.png`,
    content_type: 'image/png',
  };
}

/**
 * A row with every field set to undefined left out, so a decoy that lacks a
 * field is stored without it (a driver writes undefined as null).
 */
function defined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}

/** A row without the two timestamps the model's own clock sets. */
function withoutTimes(row: Row): Row {
  const { createdAt: _c, updatedAt: _u, ...rest } = row;
  return rest;
}

/** A committed QA command of KEY for QUEST that MARKER and NONCE_HASH own. */
function command(serial: number, over: Row = {}): Row {
  return defined({
    _id: commandId(serial),
    request_key: KEY,
    payload_hash: 'a'.repeat(64),
    quest_id: QUEST,
    expected_revision: 0,
    status: 'committed',
    attempt_token: ATTEMPT,
    attempts: 1,
    planned_assets: [
      {
        role: 'banner_en',
        folder: 'quests',
        asset: asset(serial),
        upload_state: 'confirmed',
      },
    ],
    superseded_assets: [],
    committed_revision: 1,
    qa_marker: MARKER,
    qa_cleanup_nonce_hash: NONCE_HASH,
    ...over,
  });
}

/** The marker-owned QA quest that the command of KEY committed. */
function quest(over: Row = {}): Row {
  return defined({
    _id: QUEST,
    name: 'QA contract quest',
    qa_marker: MARKER,
    media_command_key: KEY,
    media_attempt_token: ATTEMPT,
    campaign_revision: 1,
    banner_en: asset(1).url,
    ...over,
  });
}

/** A pending QA acceptance tombstone of CLEANUP_KEY for QUEST. */
function tombstone(serial: number, over: Row = {}): Row {
  return {
    _id: tombstoneId(serial),
    quest_id: QUEST,
    cleanup_key: CLEANUP_KEY,
    payload_hash: `hash-${serial}`,
    replacement_revision: 1,
    reason: 'qa-acceptance',
    asset: asset(serial),
    status: 'pending',
    attempts: 0,
    ...over,
  };
}

const identity: QuestMediaQaQuest = {
  questId: QUEST,
  qaMarker: MARKER,
  requestKey: KEY,
  attemptToken: ATTEMPT,
  revision: 1,
};

const intents: QuestMediaQaIntents = {
  questId: QUEST,
  qaMarker: MARKER,
  nonceHash: NONCE_HASH,
};

const fence: QuestMediaQaCommandFence = {
  ...intents,
  requestKey: KEY,
  attemptToken: ATTEMPT,
};

function ids(rows: ReadonlyArray<{ _id?: unknown }>) {
  return rows.map((row) => String(row._id));
}

function sortedIds(rows: ReadonlyArray<{ _id?: unknown }>) {
  return ids(rows).sort();
}

export function describeQuestMediaQaPortContract(
  name: string,
  harness: () => QuestMediaQaContractHarness,
): void {
  describe(`QuestMediaQaPort contract: ${name}`, () => {
    let h: QuestMediaQaContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('reads the command of a request key as a plain row beside another key’s command', async () => {
      await h.seed({
        commands: [command(1, { request_key: OTHER_KEY }), command(2)],
      });

      const found = await h.port().commandByRequestKey(KEY);

      expectPlainRow(found);
      expect(found).toEqual(command(2));
    });

    it('answers no command for a request key no command has', async () => {
      await h.seed({ commands: [command(1, { request_key: OTHER_KEY })] });

      await expect(h.port().commandByRequestKey(KEY)).resolves.toBeNull();
    });

    it('reads the quest that still names the command and its attempt, as a plain row', async () => {
      await h.seed({ quests: [quest()] });

      const found = await h.port().questOfCommand(QUEST, KEY, ATTEMPT);

      expectPlainRow(found);
      expect(found).toEqual(quest());
    });

    it.each([
      ['another quest id', { _id: OTHER_QUEST }],
      ['another media command key', { media_command_key: OTHER_KEY }],
      ['another media attempt token', { media_attempt_token: 'qa-attempt-2' }],
      ['no media command', { media_command_key: undefined }],
    ])(
      'answers no quest of the command for a quest with %s',
      async (_label, over) => {
        await h.seed({ quests: [quest(over)] });

        await expect(
          h.port().questOfCommand(QUEST, KEY, ATTEMPT),
        ).resolves.toBeNull();
      },
    );

    it('counts the pending tombstones of the request key and of its literal qa-cleanup prefix only', async () => {
      await h.seed({
        tombstones: [
          // Counted: the key itself, and the prefix with any attempt.
          tombstone(1, { cleanup_key: KEY }),
          tombstone(2, { cleanup_key: `qa-cleanup:${KEY}:attempt-a` }),
          tombstone(3, { cleanup_key: `qa-cleanup:${KEY}:` }),
          // Not counted: deleted rows of each branch.
          tombstone(4, { cleanup_key: KEY, status: 'deleted' }),
          tombstone(5, {
            cleanup_key: `qa-cleanup:${KEY}:attempt-a`,
            status: 'deleted',
          }),
          // Not counted: the key read as a pattern (`.` any character, `+`
          // one or more of the one before it).
          tombstone(6, {
            cleanup_key: 'qa-cleanup:quest-media:qaXcontracttkey:attempt-a',
          }),
          // Not counted: the prefix not at the start, without its closing
          // colon, and the key with more after it.
          tombstone(7, { cleanup_key: `x-qa-cleanup:${KEY}:attempt-a` }),
          tombstone(8, { cleanup_key: `qa-cleanup:${KEY}` }),
          tombstone(9, { cleanup_key: `${KEY}-more` }),
          tombstone(10, { cleanup_key: `qa-cleanup:${OTHER_KEY}:attempt-a` }),
        ],
      });

      await expect(h.port().pendingCleanupOfRequest(KEY)).resolves.toBe(3);
      await expect(
        h.port().pendingCleanupOfRequest('quest-media:qa-no-such-key'),
      ).resolves.toBe(0);
    });

    it('reads the QA acceptance tombstones of the clean-up key, quest and revision, as plain rows', async () => {
      await h.seed({
        tombstones: [
          tombstone(3, { cleanup_key: `qa-cleanup:${KEY}:qa-attempt-2` }),
          tombstone(4, { quest_id: OTHER_QUEST }),
          tombstone(5, { replacement_revision: 2 }),
          tombstone(6, { reason: 'replaced-after-commit' }),
          tombstone(1),
          tombstone(2, { status: 'deleted' }),
        ],
      });

      const found = await h.port().qaTombstones(CLEANUP_KEY, QUEST, 1);

      expectPlainRow(found);
      expect(sortedIds(found)).toEqual(
        ids([tombstone(1), tombstone(2, { status: 'deleted' })]),
      );
      expect(
        found.find((row) => String(row._id) === String(tombstoneId(1))),
      ).toEqual(tombstone(1));
      await expect(
        h.port().qaTombstones(CLEANUP_KEY, QUEST, 3),
      ).resolves.toEqual([]);
    });

    it('reads the committed QA command of the key, quest and marker, beside another key’s command', async () => {
      await h.seed({
        commands: [command(1, { request_key: OTHER_KEY }), command(2)],
      });

      const found = await h.port().committedQaCommand(KEY, QUEST, MARKER);

      expectPlainRow(found);
      expect(found).toEqual(command(2));
    });

    // A command of KEY is unique by its request key, so a decoy that meets
    // the key predicate is stored alone, never beside another of KEY.
    it.each([
      ['another quest', { quest_id: OTHER_QUEST }],
      ['another status', { status: 'committing' }],
      ['a failed status', { status: 'failed' }],
      ['another QA marker', { qa_marker: 'quest-media-qa:other-marker' }],
      ['no QA marker', { qa_marker: undefined }],
    ])(
      'answers no committed QA command for a command of the key with %s',
      async (_label, over) => {
        await h.seed({ commands: [command(1, over)] });

        await expect(
          h.port().committedQaCommand(KEY, QUEST, MARKER),
        ).resolves.toBeNull();
      },
    );

    it('answers no committed QA command for another key’s command', async () => {
      await h.seed({ commands: [command(1, { request_key: OTHER_KEY })] });

      await expect(
        h.port().committedQaCommand(KEY, QUEST, MARKER),
      ).resolves.toBeNull();
    });

    const questDecoys: Array<[string, Row]> = [
      ['another quest id', { _id: OTHER_QUEST }],
      ['another QA marker', { qa_marker: 'quest-media-qa:other-marker' }],
      ['no QA marker', { qa_marker: undefined }],
      ['another media command key', { media_command_key: OTHER_KEY }],
      ['another media attempt token', { media_attempt_token: 'qa-attempt-2' }],
      ['another campaign revision', { campaign_revision: 2 }],
    ];

    it('reads the marker-owned QA quest as a plain row', async () => {
      await h.seed({ quests: [quest()] });

      const found = await h.port().qaQuest(identity);

      expectPlainRow(found);
      expect(found).toEqual(quest());
    });

    it.each(questDecoys)(
      'answers no QA quest for a quest with %s',
      async (_label, over) => {
        await h.seed({ quests: [quest(over)] });

        await expect(h.port().qaQuest(identity)).resolves.toBeNull();
      },
    );

    it('deletes the marker-owned QA quest and leaves a quest that meets every other predicate', async () => {
      await h.seed({ quests: [quest({ _id: OTHER_QUEST }), quest()] });

      await expect(h.port().deleteQaQuest(identity)).resolves.toBe('deleted');

      expect((await h.stored()).quests).toEqual([quest({ _id: OTHER_QUEST })]);
    });

    it.each(questDecoys)(
      'answers stale and deletes nothing for a quest with %s',
      async (_label, over) => {
        const decoy = quest(over);
        await h.seed({ quests: [decoy] });

        await expect(h.port().deleteQaQuest(identity)).resolves.toBe('stale');

        expect((await h.stored()).quests).toEqual([decoy]);
      },
    );

    it('two deletes of one QA quest at once: one deletes, the other is stale', async () => {
      await h.seed({ quests: [quest()] });

      const answers = await Promise.all([
        h.port().deleteQaQuest(identity),
        h.port().deleteQaQuest(identity),
      ]);

      expect([...answers].sort()).toEqual(['deleted', 'stale']);
      expect((await h.stored()).quests).toEqual([]);
    });

    it('counts the deleted tombstones of the clean-up key only', async () => {
      await h.seed({
        tombstones: [
          tombstone(1, { status: 'deleted' }),
          tombstone(2, { status: 'deleted' }),
          tombstone(3),
          tombstone(4, { cleanup_key: KEY, status: 'deleted' }),
        ],
      });

      await expect(h.port().deletedTombstoneCount(CLEANUP_KEY)).resolves.toBe(
        2,
      );
    });

    const fenceDecoys: Array<[string, Row]> = [
      ['another request key', { request_key: OTHER_KEY }],
      ['another quest', { quest_id: OTHER_QUEST }],
      ['another attempt token', { attempt_token: 'qa-attempt-2' }],
      ['another status', { status: 'committing' }],
      ['another QA marker', { qa_marker: 'quest-media-qa:other-marker' }],
      ['another nonce hash', { qa_cleanup_nonce_hash: 'e'.repeat(64) }],
    ];

    it('stamps the clean-up time on the fenced command only, beside another key’s command', async () => {
      // A decoy that meets the request-key predicate is stored alone (below):
      // a command of KEY is unique by its request key.
      const decoy = command(1, { request_key: OTHER_KEY });
      await h.seed({ commands: [decoy, command(9)] });

      await expect(h.port().markQaObjectsDeleted(fence, AT)).resolves.toBe(
        'marked',
      );

      const { commands } = await h.stored();
      expect(commands.slice(0, 1)).toEqual([decoy]);
      // The model's own clock stamps `updatedAt` on the write, as before
      // the move; every other field is the fence's.
      expect(commands.map(withoutTimes).slice(1)).toEqual([
        { ...command(9), qa_cleanup_objects_deleted_at: AT },
      ]);
      expect(commands[1].updatedAt).toBeInstanceOf(Date);
    });

    it.each(fenceDecoys)(
      'answers lost and stamps nothing for a command with %s',
      async (_label, over) => {
        const decoy = command(1, over);
        await h.seed({ commands: [decoy] });

        await expect(h.port().markQaObjectsDeleted(fence, AT)).resolves.toBe(
          'lost',
        );

        expect((await h.stored()).commands).toEqual([decoy]);
      },
    );

    it('counts the pending tombstones of the quest only', async () => {
      await h.seed({
        tombstones: [
          tombstone(1),
          tombstone(2, { cleanup_key: OTHER_KEY }),
          tombstone(3, { status: 'deleted' }),
          tombstone(4, { quest_id: OTHER_QUEST }),
        ],
      });

      await expect(h.port().pendingTombstonesOfQuest(QUEST)).resolves.toBe(2);
    });

    it('deletes every tombstone of the quest, of any status or key, and answers how many', async () => {
      const other = tombstone(4, { quest_id: OTHER_QUEST });
      await h.seed({
        tombstones: [
          tombstone(1),
          tombstone(2, { status: 'deleted' }),
          tombstone(3, { cleanup_key: OTHER_KEY }),
          other,
        ],
      });

      await expect(h.port().deleteTombstonesOfQuest(QUEST)).resolves.toBe(3);

      expect((await h.stored()).tombstones).toEqual([other]);
      await expect(h.port().deleteTombstonesOfQuest(QUEST)).resolves.toBe(0);
    });

    it('counts every tombstone of the quest, of any status', async () => {
      await h.seed({
        tombstones: [
          tombstone(1),
          tombstone(2, { status: 'deleted' }),
          tombstone(3, { quest_id: OTHER_QUEST }),
        ],
      });

      await expect(h.port().tombstonesOfQuest(QUEST)).resolves.toBe(2);
      await expect(h.port().tombstonesOfQuest(OTHER_QUEST)).resolves.toBe(1);
    });

    // The filter has no request key, so each decoy keeps a request key of
    // its own: a command is unique by its request key in the real store.
    const intentDecoys = () => [
      command(3, { request_key: `${KEY}:decoy-3`, quest_id: OTHER_QUEST }),
      command(4, { request_key: `${KEY}:decoy-4`, status: 'failed' }),
      command(5, {
        request_key: `${KEY}:decoy-5`,
        qa_marker: 'quest-media-qa:other-marker',
      }),
      command(6, {
        request_key: `${KEY}:decoy-6`,
        qa_cleanup_nonce_hash: 'e'.repeat(64),
      }),
    ];

    it('deletes every committed QA command the marker and nonce own for the quest, and answers how many', async () => {
      await h.seed({
        commands: [
          ...intentDecoys(),
          command(1),
          command(2, { request_key: OTHER_KEY, attempt_token: 'qa-attempt-2' }),
        ],
      });

      await expect(h.port().deleteQaCommands(intents)).resolves.toBe(2);

      expect((await h.stored()).commands).toEqual(intentDecoys());
      await expect(h.port().deleteQaCommands(intents)).resolves.toBe(0);
    });

    it('counts the committed QA commands the marker and nonce own for the quest', async () => {
      await h.seed({
        commands: [
          ...intentDecoys(),
          command(1),
          command(2, { request_key: OTHER_KEY, attempt_token: 'qa-attempt-2' }),
        ],
      });

      await expect(h.port().qaCommandCount(intents)).resolves.toBe(2);
    });

    const refusals: Array<
      [
        keyof QuestMediaQaPort,
        Operation,
        (port: QuestMediaQaPort) => Promise<unknown>,
      ]
    > = [
      ['commandByRequestKey', 'read', (port) => port.commandByRequestKey(KEY)],
      [
        'questOfCommand',
        'read',
        (port) => port.questOfCommand(QUEST, KEY, ATTEMPT),
      ],
      [
        'pendingCleanupOfRequest',
        'read',
        (port) => port.pendingCleanupOfRequest(KEY),
      ],
      [
        'qaTombstones',
        'read',
        (port) => port.qaTombstones(CLEANUP_KEY, QUEST, 1),
      ],
      [
        'committedQaCommand',
        'read',
        (port) => port.committedQaCommand(KEY, QUEST, MARKER),
      ],
      ['qaQuest', 'read', (port) => port.qaQuest(identity)],
      ['deleteQaQuest', 'write', (port) => port.deleteQaQuest(identity)],
      [
        'deletedTombstoneCount',
        'read',
        (port) => port.deletedTombstoneCount(CLEANUP_KEY),
      ],
      [
        'markQaObjectsDeleted',
        'write',
        (port) => port.markQaObjectsDeleted(fence, AT),
      ],
      [
        'pendingTombstonesOfQuest',
        'read',
        (port) => port.pendingTombstonesOfQuest(QUEST),
      ],
      [
        'deleteTombstonesOfQuest',
        'write',
        (port) => port.deleteTombstonesOfQuest(QUEST),
      ],
      ['tombstonesOfQuest', 'read', (port) => port.tombstonesOfQuest(QUEST)],
      ['deleteQaCommands', 'write', (port) => port.deleteQaCommands(intents)],
      ['qaCommandCount', 'read', (port) => port.qaCommandCount(intents)],
    ];

    it.each(refusals)(
      '%s propagates the store refusal',
      async (_method, operation, run) => {
        await h.seed({
          commands: [command(1)],
          quests: [quest()],
          tombstones: [tombstone(1)],
        });
        const error = await run(h.brokenPort()).then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toMatchObject(h.refusal(operation) as object);
        expect((error as Error).message).not.toBe(UNBUILT_QUEST_MEDIA_QA_PORT);
      },
    );
  });
}
