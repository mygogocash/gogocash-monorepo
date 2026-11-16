import type {
  PartnerCircuitBreakerEventPort,
  PartnerCircuitBreakerEventRow,
} from './partner-circuit-breaker-event.port';

/** The contract every `PartnerCircuitBreakerEventPort` adapter keeps. */
export interface PartnerCircuitBreakerEventContractHarness {
  port(): PartnerCircuitBreakerEventPort;
  reset(): Promise<void>;
  /** Every stored row, read outside the port, with `_id`, without `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): PartnerCircuitBreakerEventPort;
}

const trip = (
  overrides: Partial<PartnerCircuitBreakerEventRow> = {},
): PartnerCircuitBreakerEventRow => ({
  partner_key: 'minipay',
  action_key: 'swap',
  reason: 'daily_point_cap_exhausted',
  day_utc: '2026-11-10',
  attempted_points: 5,
  cap_points: 100,
  detail: 'cap hit',
  ...overrides,
});

export function describePartnerCircuitBreakerEventPortContract(
  name: string,
  harness: () => PartnerCircuitBreakerEventContractHarness,
): void {
  describe(`PartnerCircuitBreakerEventPort contract: ${name}`, () => {
    let h: PartnerCircuitBreakerEventContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('stores the whole row and returns the id of the stored row as a string', async () => {
      const id = await h.port().insert(trip());
      expect(typeof id).toBe('string');
      const [row] = await h.stored();
      expect(String(row._id)).toBe(id);
      expect(row).toEqual(
        expect.objectContaining({ ...trip(), created_at: expect.any(Date) }),
      );
    });

    it('stores a kill-switch trip with its absent fields as null, and each insert is its own row', async () => {
      const port = h.port();
      const first = await port.insert(
        trip({
          action_key: null,
          reason: 'kill_switch',
          day_utc: null,
          attempted_points: 0,
          cap_points: null,
          detail: null,
        }),
      );
      const second = await port.insert(trip());
      expect(second).not.toBe(first);
      const rows = await h.stored();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          action_key: null,
          day_utc: null,
          cap_points: null,
          detail: null,
        }),
      );
    });

    it('lets the schema refuse a reason it does not know, as a failure', async () => {
      await expect(
        h.port().insert(trip({ reason: 'bogus' as never })),
      ).rejects.toThrow();
      expect(await h.stored()).toEqual([]);
    });

    it('throws when the database fails, never an id', async () => {
      await expect(h.brokenPort().insert(trip())).rejects.toThrow();
    });
  });
}
