import {
  SPONSOR_REQUIRED_INDEXES,
  sponsorIndexMatches,
} from './sponsor-index.contract';
import { migrateSponsorIndexes } from './sponsor-index.migration';

describe('sponsor index contract', () => {
  it('pins the exact MVP-E + MVP-S money-path index names', () => {
    expect(
      SPONSOR_REQUIRED_INDEXES.map(
        ({ collection, name }) => `${collection}.${name}`,
      ),
    ).toEqual([
      'sponsor_links.uniq_sponsor_link_code',
      'attribution_events.uniq_attribution_conversion_confirm',
      'attribution_events.attribution_click_id_1',
      'attribution_events.attribution_user_mission_occurred',
      'attribution_events.uniq_attribution_saas_idempotency',
      'sponsor_invoices.sponsor_invoice_campaign_kind',
    ]);
  });

  it('requires partial filter on confirm conversion uniqueness', () => {
    const required = SPONSOR_REQUIRED_INDEXES.find(
      ({ name }) => name === 'uniq_attribution_conversion_confirm',
    )!;
    expect(
      sponsorIndexMatches(
        {
          name: required.name,
          key: { ...required.key },
          unique: true,
          partialFilterExpression: {
            type: 'confirm',
            conversion_id: { $type: 'string' },
          },
        },
        required,
      ),
    ).toBe(true);
    expect(
      sponsorIndexMatches(
        {
          name: required.name,
          key: { ...required.key },
          unique: true,
        },
        required,
      ),
    ).toBe(false);
  });

  it('requires partial filter on SaaS idempotency uniqueness (#2467)', () => {
    const required = SPONSOR_REQUIRED_INDEXES.find(
      ({ name }) => name === 'uniq_attribution_saas_idempotency',
    )!;
    expect(
      sponsorIndexMatches(
        {
          name: required.name,
          key: { ...required.key },
          unique: true,
          partialFilterExpression: {
            type: { $in: ['trial_started', 'activated', 'paid_converted'] },
            idempotency_key: { $type: 'string' },
          },
        },
        required,
      ),
    ).toBe(true);
    expect(
      sponsorIndexMatches(
        {
          name: required.name,
          key: { ...required.key },
          unique: true,
        },
        required,
      ),
    ).toBe(false);
  });
});

describe('sponsor index migration', () => {
  function fixture() {
    const indexes = new Map<
      string,
      Array<{
        name: string;
        key: object;
        unique?: boolean;
        partialFilterExpression?: Record<string, unknown>;
      }>
    >();
    const createIndex = jest.fn(
      async (
        collection: string,
        key: Record<string, number>,
        options: {
          name: string;
          unique?: true;
          partialFilterExpression?: Record<string, unknown>;
        },
      ) => {
        const rows = indexes.get(collection) ?? [
          { name: '_id_', key: { _id: 1 } },
        ];
        rows.push({
          name: options.name,
          key,
          ...(options.unique ? { unique: true } : {}),
          ...(options.partialFilterExpression
            ? { partialFilterExpression: options.partialFilterExpression }
            : {}),
        });
        indexes.set(collection, rows);
        return options.name;
      },
    );
    const database = {
      collection: jest.fn((collection: string) => ({
        indexes: jest.fn(
          async () =>
            indexes.get(collection) ?? [{ name: '_id_', key: { _id: 1 } }],
        ),
        createIndex: jest.fn(
          (
            key: Record<string, number>,
            options: {
              name: string;
              unique?: true;
              partialFilterExpression?: Record<string, unknown>;
            },
          ) => createIndex(collection, key, options),
        ),
      })),
    };
    return { database, createIndex };
  }

  it('dry-run reports every definition missing on empty collections', async () => {
    const { database, createIndex } = fixture();
    const report = await migrateSponsorIndexes(database as never, {
      apply: false,
    });
    expect(createIndex).not.toHaveBeenCalled();
    expect(report.ready).toBe(false);
    expect(report.indexes).toHaveLength(SPONSOR_REQUIRED_INDEXES.length);
    expect(report.indexes.every((row) => row.action === 'missing')).toBe(true);
  });

  it('apply creates unique link code and confirm conversion pins', async () => {
    const { database, createIndex } = fixture();
    const report = await migrateSponsorIndexes(database as never, {
      apply: true,
    });
    expect(report.ready).toBe(true);
    expect(createIndex).toHaveBeenCalledWith(
      'sponsor_links',
      { code: 1 },
      { name: 'uniq_sponsor_link_code', unique: true },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'attribution_events',
      { conversion_id: 1 },
      {
        name: 'uniq_attribution_conversion_confirm',
        unique: true,
        partialFilterExpression: {
          type: 'confirm',
          conversion_id: { $type: 'string' },
        },
      },
    );
    expect(createIndex).toHaveBeenCalledWith(
      'attribution_events',
      { idempotency_key: 1 },
      {
        name: 'uniq_attribution_saas_idempotency',
        unique: true,
        partialFilterExpression: {
          type: { $in: ['trial_started', 'activated', 'paid_converted'] },
          idempotency_key: { $type: 'string' },
        },
      },
    );
  });
});
