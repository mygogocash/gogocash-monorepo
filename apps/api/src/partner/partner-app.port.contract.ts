import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type {
  PartnerAppPort,
  PartnerAppRow,
  PartnerAppSeedFields,
} from './partner-app.port';

/** The contract every `PartnerAppPort` adapter keeps. */
export interface PartnerAppContractHarness {
  port(): PartnerAppPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, without `_id` and `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): PartnerAppPort;
}

const action = (key: string, enabled = true) => ({
  action_key: key,
  verification_mode: 'partner_attested' as const,
  rank_bearing: false,
  value_kind: 'count' as const,
  settlement_hold_hours: 0,
  per_user_cap: null,
  enabled,
});

const app = (
  key: string,
  overrides: Partial<PartnerAppRow> = {},
): PartnerAppRow => ({
  partner_key: key,
  display_name: `App ${key}`,
  status: 'draft',
  identity: { primary: 'wallet_address' },
  auth_mode: 'hmac',
  actions: [action('swap')],
  chain_config: null,
  ingest_limits: {
    max_batch: 100,
    max_body_bytes: 262_144,
    replay_window_hours: 24,
  },
  deeplink_key: key,
  daily_point_cap: null,
  config_revision: 0,
  ...overrides,
});

export function describePartnerAppPortContract(
  name: string,
  harness: () => PartnerAppContractHarness,
): void {
  describe(`PartnerAppPort contract: ${name}`, () => {
    let h: PartnerAppContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('lists nothing from an empty registry, and every app sorted by partner_key whatever order they were added in', async () => {
      await expect(h.port().list()).resolves.toEqual([]);
      for (const key of ['zeta', 'alpha', 'minipay'])
        await h.port().insert(app(key));
      const rows = await h.port().list();
      expectPlainRow(rows);
      expect(rows.map((r) => r.partner_key)).toEqual([
        'alpha',
        'minipay',
        'zeta',
      ]);
    });

    it('finds an app by its exact key, and null for a key it does not hold', async () => {
      await h
        .port()
        .insert(
          app('minipay', {
            chain_config: {
              chain_id: 42220,
              confirmations: 2,
              token_allowlist: ['0xa'],
            },
          }),
        );
      const found = await h.port().findByKey('minipay');
      expectPlainRow(found);
      expect(found).toEqual(
        expect.objectContaining({
          partner_key: 'minipay',
          chain_config: expect.objectContaining({
            chain_id: 42220,
            token_allowlist: ['0xa'],
          }),
          actions: [
            expect.objectContaining({ action_key: 'swap', enabled: true }),
          ],
        }),
      );
      await expect(h.port().findByKey('MiniPay')).resolves.toBeNull();
      await expect(h.port().findByKey('nope')).resolves.toBeNull();
    });

    it('adds an app and returns it as stored, with the schema defaults and time stamps', async () => {
      const row = await h.port().insert(app('minipay'));
      expectPlainRow(row);
      expect(row._id).toBeInstanceOf(Types.ObjectId);
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toBeInstanceOf(Date);
      expect(row.chain_config).toBeNull();
      expect(row.daily_point_cap).toBeNull();
      expect(row.config_revision).toBe(0);
      expect(row.ingest_limits).toEqual({
        max_batch: 100,
        max_body_bytes: 262_144,
        replay_window_hours: 24,
      });
      const [stored] = await h.stored();
      expect(stored).toEqual(
        expect.objectContaining({ partner_key: 'minipay', status: 'draft' }),
      );
    });

    it('lowercases the key it stores, and refuses a second app with the same key as a failure', async () => {
      await h.port().insert(app('MiniPay'));
      expect((await h.stored())[0].partner_key).toBe('minipay');
      await expect(h.port().insert(app('minipay'))).rejects.toThrow();
      expect(await h.stored()).toHaveLength(1);
    });

    it('lets the schema refuse a status it does not know', async () => {
      await expect(
        h.port().insert(app('x', { status: 'bogus' as never })),
      ).rejects.toThrow();
    });

    it('overwrites only the seed-owned fields and returns the app after the write', async () => {
      await h.port().insert(
        app('minipay', {
          display_name: 'Edited by an operator',
          daily_point_cap: 50,
          config_revision: 7,
        }),
      );
      const seed: PartnerAppSeedFields = {
        status: 'sandbox',
        identity: { primary: 'phone_hash' },
        auth_mode: 'bearer',
        actions: [action('a'), action('b', false)],
        deeplink_key: 'minipay-2',
      };
      const after = await h.port().overwriteSeedFields('minipay', seed);
      expectPlainRow(after);
      expect(after).toEqual(
        expect.objectContaining({
          status: 'sandbox',
          identity: { primary: 'phone_hash' },
          auth_mode: 'bearer',
          deeplink_key: 'minipay-2',
          display_name: 'Edited by an operator',
          daily_point_cap: 50,
          config_revision: 7,
        }),
      );
      expect(after?.actions.map((a) => a.action_key)).toEqual(['a', 'b']);
      expect(after?.actions[1].enabled).toBe(false);
    });

    it('answers null, and writes nothing, when there is no app with that key', async () => {
      await h.port().insert(app('other'));
      const seed: PartnerAppSeedFields = {
        status: 'draft',
        identity: { primary: 'wallet_address' },
        auth_mode: 'hmac',
        actions: [],
        deeplink_key: 'x',
      };
      await expect(
        h.port().overwriteSeedFields('minipay', seed),
      ).resolves.toBeNull();
      expect(await h.stored()).toHaveLength(1);
    });

    it('throws from every method when the database fails, never an empty answer or null', async () => {
      const port = h.brokenPort();
      await expect(port.list()).rejects.toThrow();
      await expect(port.findByKey('minipay')).rejects.toThrow();
      await expect(port.insert(app('minipay'))).rejects.toThrow();
      await expect(
        port.overwriteSeedFields('minipay', {
          status: 'draft',
          identity: { primary: 'wallet_address' },
          auth_mode: 'hmac',
          actions: [],
          deeplink_key: 'x',
        }),
      ).rejects.toThrow();
    });
  });
}
