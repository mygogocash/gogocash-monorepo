import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  UntaggedOrderAlertSettingsPort,
  UntaggedOrderAlertSettingsWrite,
} from './untagged-order-alert-settings.port';

/**
 * The contract every `UntaggedOrderAlertSettingsPort` adapter keeps
 * (#6401 Part 5). The MongoDB adapter runs it now; a Postgres adapter runs
 * the same suite.
 *
 * A store failure rejects with an error whose message is not the unfinished
 * port sentinel. A fulfilled promise fails this helper, so an adapter that
 * swallows the store error cannot pass. The red run points both ports at a
 * stub that throws that sentinel, so those tests fail on the assertion until
 * a real adapter is wired. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'untagged-order alert settings port is not built';

export interface UntaggedOrderAlertSettingsContractHarness {
  port(): UntaggedOrderAlertSettingsPort;
  reset(): Promise<void>;
  /** Every settings row, read outside the port, without `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  store(row: Record<string, unknown>): Promise<void>;
  brokenPort(): UntaggedOrderAlertSettingsPort;
}

const PAST = new Date('2026-11-01T00:00:00.000Z');

const CREATE: UntaggedOrderAlertSettingsWrite = {
  weekly_threshold: 7,
  alert_enabled: true,
  updated_by: 'admin-1',
};

const UPDATE: UntaggedOrderAlertSettingsWrite = {
  weekly_threshold: 9,
  alert_enabled: true,
  updated_by: 'admin-2',
};

function otherRow(): Record<string, unknown> {
  return {
    _id: 'other-settings',
    weekly_threshold: 2,
    alert_enabled: false,
    updated_by: 'someone-else',
    note: 'leave-me',
    createdAt: PAST,
    updatedAt: PAST,
  };
}

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(TypeError);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

export function describeUntaggedOrderAlertSettingsPortContract(
  name: string,
  harness: () => UntaggedOrderAlertSettingsContractHarness,
): void {
  describe(`UntaggedOrderAlertSettingsPort contract: ${name}`, () => {
    let h: UntaggedOrderAlertSettingsContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('settings read the default when no row exists', async () => {
      await expect(h.port().read()).resolves.toBeNull();
    });

    it('reads a stored settings row as a plain object', async () => {
      await h.store({
        _id: 'singleton',
        weekly_threshold: 7,
        alert_enabled: true,
        updated_by: 'admin-1',
      });
      const row = await h.port().read();
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          _id: 'singleton',
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'admin-1',
        }),
      );
    });

    it('an update creates the row through $setOnInsert', async () => {
      const other = otherRow();
      await h.store(other);
      await expect(h.port().update(CREATE)).resolves.toBeUndefined();
      const rows = await h.stored();
      const created = rows.find((row) => row._id === 'singleton');
      const untouched = rows.find((row) => row._id === 'other-settings');
      expect(created).toEqual(
        expect.objectContaining({
          _id: 'singleton',
          weekly_threshold: 7,
          alert_enabled: true,
          updated_by: 'admin-1',
        }),
      );
      expect(created?.createdAt).toBeInstanceOf(Date);
      expect(created?.updatedAt).toBeInstanceOf(Date);
      expect(untouched).toEqual(other);
    });

    it('an update sets updated_by and updatedAt and leaves createdAt, an extra field, and a second row untouched', async () => {
      const other = otherRow();
      await h.store({
        _id: 'singleton',
        weekly_threshold: 7,
        alert_enabled: true,
        updated_by: 'admin-1',
        note: 'kept',
        createdAt: PAST,
        updatedAt: PAST,
      });
      await h.store(other);
      await h.port().update(UPDATE);
      const rows = await h.stored();
      const saved = rows.find((row) => row._id === 'singleton');
      const untouched = rows.find((row) => row._id === 'other-settings');
      expect(saved).toEqual(
        expect.objectContaining({
          _id: 'singleton',
          weekly_threshold: 9,
          alert_enabled: true,
          updated_by: 'admin-2',
          note: 'kept',
        }),
      );
      expect(saved?.createdAt).toEqual(PAST);
      const updatedAt = saved?.updatedAt;
      expect(updatedAt).toBeInstanceOf(Date);
      expect(
        updatedAt instanceof Date && updatedAt.getTime() > PAST.getTime(),
      ).toBe(true);
      expect(untouched).toEqual(other);
    });

    it('read throws when the database fails and does not answer null', async () => {
      await expectStoreFailure(() => h.brokenPort().read());
    });

    it('update throws when the database fails', async () => {
      await expectStoreFailure(() => h.brokenPort().update(CREATE));
    });
  });
}
