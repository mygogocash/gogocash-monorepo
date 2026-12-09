import { SEA_ADMIN_REGION } from '../admin-geo-scope';
import type { AdminScopeService } from '../admin-scope.service';

/**
 * #6402 Part 18b: `AdminScopeService` over a real store, through the real
 * `MongoAdminScopeAdapter`. It runs on the in-memory stand-in (CI) and on a
 * real replica set, so each moved call site has a test on both legs that
 * fails when the service sends the wrong thing to the port or swallows the
 * port's failure. The service unit spec's model stand-ins ignore their
 * filters; these stores do not.
 */
export type ScopeSeedRow = { _id: string } & Record<string, unknown>;

export interface AdminScopeServiceHarness {
  /** The service over the store, through the MongoDB adapter. */
  service(): AdminScopeService;
  /** The service over a store that fails every read and every write. */
  brokenService(): AdminScopeService;
  /**
   * The service over a store whose regions answer and whose admin account
   * read fails, so a swallowed account failure cannot hide behind a failing
   * region read.
   */
  accountsDownService(): AdminScopeService;
  reset(): Promise<void>;
  storeRegions(rows: ScopeSeedRow[]): Promise<void>;
  storeAccounts(rows: ScopeSeedRow[]): Promise<void>;
  /** Every region row as stored, in stored order. */
  storedRegions(): Promise<Array<Record<string, unknown>>>;
}

const hex = (n: number) => `18b1${n.toString(16).padStart(20, '0')}`;

const regionFields = (rows: Array<Record<string, unknown>>) =>
  rows.map(({ slug, label, countryCodes }) => ({ slug, label, countryCodes }));

export function describeAdminScopeServiceOverStore(
  name: string,
  makeHarness: () => AdminScopeServiceHarness,
): void {
  describe(`AdminScopeService over the scope port: ${name}`, () => {
    let h: AdminScopeServiceHarness;

    beforeEach(async () => {
      h = makeHarness();
      await h.reset();
    });

    describe('onModuleInit', () => {
      it('seeds the compiled region after a region of another slug', async () => {
        await h.storeRegions([
          {
            _id: hex(1),
            slug: 'aa-decoy',
            label: 'Decoy',
            countryCodes: ['VN'],
          },
        ]);
        await h.service().onModuleInit();
        expect(regionFields(await h.storedRegions())).toStrictEqual([
          { slug: 'aa-decoy', label: 'Decoy', countryCodes: ['VN'] },
          {
            slug: SEA_ADMIN_REGION.slug,
            label: SEA_ADMIN_REGION.label,
            countryCodes: [...SEA_ADMIN_REGION.countryCodes],
          },
        ]);
      });

      it('keeps a stored region of the compiled slug as an operator left it', async () => {
        const kept = {
          _id: hex(2),
          slug: SEA_ADMIN_REGION.slug,
          label: 'South East Asia',
          countryCodes: ['TH'],
        };
        await h.storeRegions([kept]);
        await h.service().onModuleInit();
        expect(regionFields(await h.storedRegions())).toStrictEqual(
          regionFields([kept]),
        );
      });

      it('fails the boot when the store stays down through every retry', async () => {
        await expect(h.brokenService().onModuleInit()).rejects.toBeDefined();
      }, 30_000);
    });

    describe('listRegions', () => {
      it('answers the stored regions by slug, each with its own country list', async () => {
        await h.storeRegions([
          { _id: hex(3), slug: 'zz', label: 'Zed', countryCodes: ['VN'] },
          { _id: hex(4), slug: 'aa', label: 'Ay', countryCodes: ['TH', 'LA'] },
        ]);
        expect(await h.service().listRegions()).toStrictEqual([
          { slug: 'aa', label: 'Ay', countryCodes: ['TH', 'LA'] },
          { slug: 'zz', label: 'Zed', countryCodes: ['VN'] },
        ]);
      });

      it('answers the compiled region for an empty store', async () => {
        expect(await h.service().listRegions()).toStrictEqual([
          SEA_ADMIN_REGION,
        ]);
      });

      it('rejects when the region read fails, never the compiled region', async () => {
        await expect(h.brokenService().listRegions()).rejects.toBeDefined();
      });
    });

    describe('resolveFromRequest', () => {
      const decoy = {
        _id: hex(10),
        email: 'hq@example.invalid',
        scope: { kind: 'hq' },
      };
      const wanted = {
        _id: hex(11),
        email: 'vn@example.invalid',
        scope: { kind: 'country', countryCodes: ['VN'] },
      };

      it('reads the stored scope of the admin a token without scope names', async () => {
        await h.storeAccounts([decoy, wanted]);
        const access = await h
          .service()
          .resolveFromRequest({ user: { sub: wanted._id } });
        expect(access.countrySet).toEqual(['VN']);
      });

      it('reads head office for a token naming no stored admin', async () => {
        await h.storeAccounts([decoy, wanted]);
        const access = await h
          .service()
          .resolveFromRequest({ user: { sub: hex(99) } });
        expect(access.countrySet).toBe('all');
      });

      it('rejects when the stored admin read fails, never head office', async () => {
        await h.storeRegions([
          {
            _id: hex(12),
            slug: 'mekong',
            label: 'Mekong',
            countryCodes: ['VN'],
          },
        ]);
        const service = h.accountsDownService();
        // The regions still answer, so the request can fail only at the
        // account read.
        expect(await service.listRegions()).toStrictEqual([
          { slug: 'mekong', label: 'Mekong', countryCodes: ['VN'] },
        ]);
        await expect(
          service.resolveFromRequest({ user: { sub: wanted._id } }),
        ).rejects.toBeDefined();
      });
    });
  });
}
