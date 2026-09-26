import {
  assertQuestTaskV2MigrationApplyAllowed,
  assertQuestTaskV2MigrationTarget,
  questTaskV2FlagEnabled,
  questTaskV2MigrationExitCode,
} from './quest-task-v2-migration.cli';

describe('task-v2 index migration CLI decisions', () => {
  it.each([
    ['true', true],
    [' TRUE ', true],
    ['True\n', true],
    ['false', false],
    ['1', false],
    ['', false],
    [undefined, false],
  ])(
    'reads QUEST_TASK_V2_ENABLED=%p like the runtime (%p)',
    (value, enabled) => {
      expect(questTaskV2FlagEnabled(value)).toBe(enabled);
    },
  );

  it('refuses apply when the flag is on in any casing or padding', () => {
    expect(() =>
      assertQuestTaskV2MigrationApplyAllowed({
        apply: true,
        questTaskV2Enabled: ' TRUE ',
      }),
    ).toThrow('Disable QUEST_TASK_V2_ENABLED');
    expect(() =>
      assertQuestTaskV2MigrationApplyAllowed({
        apply: false,
        questTaskV2Enabled: ' TRUE ',
      }),
    ).not.toThrow();
    expect(() =>
      assertQuestTaskV2MigrationApplyAllowed({
        apply: true,
        questTaskV2Enabled: 'false',
      }),
    ).not.toThrow();
  });

  it('keeps the exact --confirm-database requirement for apply', () => {
    expect(() =>
      assertQuestTaskV2MigrationTarget({
        apply: true,
        confirmDatabase: undefined,
        databaseName: 'gogocash',
      }),
    ).toThrow('Apply requires --confirm-database=gogocash.');
    expect(() =>
      assertQuestTaskV2MigrationTarget({
        apply: true,
        confirmDatabase: 'test',
        databaseName: 'gogocash',
      }),
    ).toThrow('Apply requires --confirm-database=gogocash.');
    expect(() =>
      assertQuestTaskV2MigrationTarget({
        apply: true,
        confirmDatabase: 'gogocash',
        databaseName: 'gogocash',
      }),
    ).not.toThrow();
    expect(() =>
      assertQuestTaskV2MigrationTarget({
        apply: false,
        confirmDatabase: undefined,
        databaseName: 'gogocash',
      }),
    ).not.toThrow();
  });

  it('exits 1 for a dry-run with blockers', () => {
    expect(
      questTaskV2MigrationExitCode({
        ready_to_apply: false,
        migration_complete: false,
      }),
    ).toBe(1);
  });

  it('exits 1 for an applicable but not yet migrated dry-run', () => {
    expect(
      questTaskV2MigrationExitCode({
        ready_to_apply: true,
        migration_complete: false,
      }),
    ).toBe(1);
  });

  it('exits 0 only when nothing blocks and the migration is complete', () => {
    expect(
      questTaskV2MigrationExitCode({
        ready_to_apply: true,
        migration_complete: true,
      }),
    ).toBe(0);
  });
});
