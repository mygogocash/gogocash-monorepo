import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { CountriesService } from 'src/countries/countries.service';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { StoredMediaService } from 'src/media/stored-media.service';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { captureEveryLog } from 'src/test-support/capture-every-log';

import { AdminActivityService } from './activity/admin-activity.service';
import {
  AdminCategoryPort,
  type CategoryRow,
  type LegacyCategoryEdit,
  type LegacyCategorySave,
} from './admin-category.port';
import { AdminService } from './admin.service';
import { HQ_ACCESS } from './scope/admin-geo-scope';

/**
 * #6402 Part 28: the category update methods of `AdminService` on
 * `AdminCategoryPort`, in CI. The service runs on a stub port that logs every
 * call, in order, beside the policy module's switch, metadata save and rename
 * reservation, the durable media write, the image store, the cleanup journal
 * and the audit append, with every model a bare object (so a call that went
 * past the port would throw). Each case pins main's sequence: which port call
 * carries which id (the admin's text for the two reads by the route's id, the
 * 24 lower-case hex characters everywhere else), which token (one bridged
 * from the media run's own session, `mongoTokenFor`), the port's null turned
 * into main's 404 or 409, the named duplicate into main's 400, and every
 * failure on its own stopping what came after it.
 * `admin-categories-update-*.recorded.mongo.spec.ts` pin the same route on a
 * real replica set, byte for byte, but skip in CI.
 */
const ID = '6428fb000000000000000001';
const UPPER = ID.toUpperCase();
const OID = new Types.ObjectId(ID);
const ADMIN = {
  id: 'synthetic-admin-28',
  label: 'synthetic-admin-28@example.invalid',
};
const MEDIA = 'https://media.example.invalid/categories';

/** The media run's own session: an open transaction, so the commit can bridge a token from it. */
const SESSION = { id: 'synthetic-media-run-session' };
Object.defineProperty(SESSION, 'transaction', {
  value: { isActive: true },
  enumerable: false,
});

/** A category as a read answers it. */
function category(overrides: Record<string, unknown> = {}): CategoryRow {
  return {
    _id: OID,
    name: 'Synthetic Category',
    name_normalized: 'synthetic category',
    lifecycle_status: 'active',
    revision: 3,
    image: `${MEDIA}/old.png`,
    banner: `${MEDIA}/old-wide.png`,
    ...overrides,
  };
}

/** A token as a log reads it: bridged from the media run's session, or not. */
function shownTx(tx: unknown): string {
  try {
    return (mongoSessionOf(tx as TransactionToken) as unknown) === SESSION
      ? 'tx(media session)'
      : 'tx(another session)';
  } catch {
    return 'no tx';
  }
}

const IMAGE = {
  fieldname: 'image',
  originalname: 'fresh.png',
  mimetype: 'image/png',
  buffer: Buffer.from('synthetic'),
  size: 9,
} as Express.Multer.File;
const BANNER = { ...IMAGE, fieldname: 'banner', originalname: 'wide.png' };

type World = 'legacy' | 'enforced';

async function build(world: World) {
  const log: string[] = [];
  const say = (line: string) => log.push(line);
  const port = {
    storedCategory: jest.fn(async (id: string): Promise<CategoryRow | null> => {
      say(`port.storedCategory ${id}`);
      return category({ image: 7 });
    }),
    categoryToEdit: jest.fn(async (id: string): Promise<CategoryRow | null> => {
      say(`port.categoryToEdit ${id}`);
      return category({ image: '7' });
    }),
    saveLegacyCategory: jest.fn(
      async (
        id: string,
        edit: LegacyCategoryEdit,
      ): Promise<LegacyCategorySave> => {
        say(`port.saveLegacyCategory ${id} ${JSON.stringify(edit)}`);
        return {
          outcome: 'saved',
          category: category({ ...edit, image: String(edit.image) }),
        };
      },
    ),
    activeCategoryInRun: jest.fn(
      async (id: string, tx: TransactionToken): Promise<CategoryRow | null> => {
        say(`port.activeCategoryInRun ${id} ${shownTx(tx)}`);
        return category({ image_asset: { url: `${MEDIA}/old.png` } });
      },
    ),
    saveCategoryAtRevision: jest.fn(
      async (
        id: string,
        revision: unknown,
        set: Readonly<Record<string, unknown>>,
        tx: TransactionToken,
      ): Promise<CategoryRow | null> => {
        say(
          `port.saveCategoryAtRevision ${id} ${JSON.stringify(revision)} ${Object.keys(set).join(',')} ${shownTx(tx)}`,
        );
        return category({ ...set, revision: 4 });
      },
    ),
    committedCategory: jest.fn(async (id: string) => {
      say(`port.committedCategory ${id}`);
      return category({ banner: 7 });
    }),
  };
  const categoryIntegrity = {
    withNormalWrite: async ({
      legacy,
      enforced,
    }: {
      legacy: () => Promise<unknown>;
      enforced: () => Promise<unknown>;
    }) => (world === 'enforced' ? enforced() : legacy()),
    updateLegacyCategoryMetadata: jest.fn(async (id: string, edit: unknown) => {
      say(`metadata ${id} ${JSON.stringify(edit)}`);
      return category({ name: 'Synthetic Metadata' });
    }),
    reserveLegacyCategoryRenameInSession: jest.fn(
      async (id: string, name: string, session: unknown) => {
        say(
          `reserve ${id} ${name} ${session === SESSION ? 'the media session' : 'another session'}`,
        );
        return { name, name_normalized: name.toLowerCase() };
      },
    ),
  };
  let replay = false;
  const policyMediaWrite = {
    execute: jest.fn(
      async (input: {
        requestKey: string;
        ownerId: unknown;
        uploads: Array<{ role: string }>;
        commit: (assets: unknown, session: unknown) => Promise<unknown>;
        readCommittedOwner: () => Promise<unknown>;
      }) => {
        say(`media write ${input.uploads.map((u) => u.role).join(',')}`);
        if (replay) return input.readCommittedOwner();
        const assets = Object.fromEntries(
          input.uploads.map((upload) => [
            upload.role,
            { url: `${MEDIA}/new-${upload.role}.png` },
          ]),
        );
        return input.commit(assets, SESSION);
      },
    ),
  };
  const policyMediaCleanup = {
    journalLegacyReplacements: jest.fn(
      async (input: { references: unknown[] }, scope: unknown) => {
        say(`journal ${JSON.stringify(input.references)} ${shownTx(scope)}`);
        return [];
      },
    ),
    processRequest: async () => {
      say('cleanup');
      return { deleted: 0, pending: 0 };
    },
  };
  const storedMediaService = {
    replace: jest.fn(
      async (file: { fieldname: string }, _f: string, existing: unknown) => {
        say(`replace ${file.fieldname} ${JSON.stringify(existing)}`);
        return `${MEDIA}/replaced-${file.fieldname}.png`;
      },
    ),
  };
  const adminActivity = {
    append: jest.fn(async (entry: { action: string; metadata?: unknown }) => {
      say(`audit ${entry.action}`);
    }),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminCategoryPort, useValue: port },
      { provide: CategoryIntegrityService, useValue: categoryIntegrity },
      { provide: PolicyMediaWriteService, useValue: policyMediaWrite },
      { provide: PolicyMediaCleanupService, useValue: policyMediaCleanup },
      { provide: StoredMediaService, useValue: storedMediaService },
      { provide: AdminActivityService, useValue: adminActivity },
      { provide: CountriesService, useValue: {} },
    ],
  })
    // Every other dependency, every model included, is a bare object: a
    // moved call that went to a model instead of the port would throw.
    .useMocker(() => ({}))
    .compile();
  return {
    service: moduleRef.get(AdminService),
    port,
    log,
    categoryIntegrity,
    policyMediaCleanup,
    adminActivity,
    replayCommitted: () => {
      replay = true;
    },
  };
}

/** What a promise rejected with; fails the test when it resolves. */
async function rejectionOf(answer: Promise<unknown>): Promise<unknown> {
  let error: unknown;
  let rejected = false;
  try {
    await answer;
  } catch (thrown) {
    rejected = true;
    error = thrown;
  }
  expect(rejected).toBe(true);
  return error;
}

describe('AdminService category updates on AdminCategoryPort (#6402 Part 28)', () => {
  describe('the legacy world', () => {
    it("reads the audit's before as stored and the category as the schema reads it, by the admin's text, then saves by the 24 hex characters", async () => {
      const h = await build('legacy');
      await h.service.updateCategory(
        UPPER,
        { name: 'Synthetic Renamed' },
        HQ_ACCESS,
        ADMIN,
      );
      expect(h.log).toEqual([
        `port.storedCategory ${UPPER}`,
        `port.categoryToEdit ${UPPER}`,
        `port.saveLegacyCategory ${ID} {"name":"Synthetic Renamed","image":"7","banner":"${MEDIA}/old-wide.png"}`,
        'audit category.updated',
      ]);
    });

    it("writes the audit row's change from the before as stored: a number image read as 7 and saved back as text '7' is a change", async () => {
      const h = await build('legacy');
      await h.service.updateCategory(ID, {}, HQ_ACCESS, ADMIN);
      const entry = h.adminActivity.append.mock.calls[0][0] as {
        metadata: { changes: unknown[] };
      };
      expect(entry.metadata.changes).toEqual([
        { field: 'image', from: 7, to: '7' },
      ]);
    });

    it('reads no before with a caller that has no subject', async () => {
      const h = await build('legacy');
      await h.service.updateCategory(
        ID,
        { name: 'Synthetic Renamed' },
        HQ_ACCESS,
      );
      expect(h.port.storedCategory).not.toHaveBeenCalled();
      expect(h.log[0]).toBe(`port.categoryToEdit ${ID}`);
    });

    it('hands each upload the image the schema read as the one it replaces, and saves the new addresses', async () => {
      const h = await build('legacy');
      await h.service.updateCategory(
        ID,
        { image: IMAGE, banner: BANNER },
        HQ_ACCESS,
      );
      expect(h.log).toEqual([
        `port.categoryToEdit ${ID}`,
        'replace image "7"',
        `replace banner "${MEDIA}/old-wide.png"`,
        `port.saveLegacyCategory ${ID} {"image":"${MEDIA}/replaced-image.png","banner":"${MEDIA}/replaced-banner.png"}`,
      ]);
    });

    it("answers 404 'Category not found' and saves nothing when the read finds no category", async () => {
      const h = await build('legacy');
      h.port.categoryToEdit.mockResolvedValueOnce(null);
      const failure = await rejectionOf(
        h.service.updateCategory(ID, { name: 'Synthetic Renamed' }, HQ_ACCESS),
      );
      expect(failure).toBeInstanceOf(NotFoundException);
      expect((failure as Error).message).toBe('Category not found');
      expect(h.port.saveLegacyCategory).not.toHaveBeenCalled();
    });

    it("turns the named duplicate into main's 400, naming the name sent", async () => {
      const h = await build('legacy');
      h.port.saveLegacyCategory.mockResolvedValueOnce({ outcome: 'duplicate' });
      const failure = await rejectionOf(
        h.service.updateCategory(ID, { name: 'Synthetic Taken' }, HQ_ACCESS),
      );
      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as Error).message).toBe(
        'A category named "Synthetic Taken" already exists.',
      );
    });

    it.each([
      [
        'a duplicate on a save with no name',
        Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
        {},
      ],
      [
        'a coded error on a rename',
        Object.assign(new Error('operation exceeded time limit'), { code: 50 }),
        { name: 'Synthetic Renamed' },
      ],
    ])(
      'lets %s through as the port rejected it: no HttpException, so a 500',
      async (_case, error, edit) => {
        const h = await build('legacy');
        h.port.saveLegacyCategory.mockRejectedValueOnce(error);
        const failure = await rejectionOf(
          h.service.updateCategory(ID, edit, HQ_ACCESS, ADMIN),
        );
        expect(failure).toBe(error);
        expect(failure).not.toBeInstanceOf(HttpException);
        expect(h.adminActivity.append).not.toHaveBeenCalled();
      },
    );

    it('answers the null of a category removed after the read, with no audit row', async () => {
      const h = await build('legacy');
      h.port.saveLegacyCategory.mockResolvedValueOnce({
        outcome: 'saved',
        category: null,
      });
      await expect(
        h.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed' },
          HQ_ACCESS,
          ADMIN,
        ),
      ).resolves.toBeNull();
      expect(h.adminActivity.append).not.toHaveBeenCalled();
    });

    it('stops at a failed audit read: nothing is read or saved after it', async () => {
      const h = await build('legacy');
      const error = new Error('synthetic store failure');
      h.port.storedCategory.mockRejectedValueOnce(error);
      await expect(
        h.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed' },
          HQ_ACCESS,
          ADMIN,
        ),
      ).rejects.toBe(error);
      // The rejection replaced the logging stand-in for that one call.
      expect(h.port.storedCategory.mock.calls).toEqual([[ID]]);
      expect(h.log).toEqual([]);
    });

    it('stops at a failed read: nothing is saved', async () => {
      const h = await build('legacy');
      const error = new Error('synthetic store failure');
      h.port.categoryToEdit.mockRejectedValueOnce(error);
      await expect(
        h.service.updateCategory(ID, { name: 'Synthetic Renamed' }, HQ_ACCESS),
      ).rejects.toBe(error);
      expect(h.port.saveLegacyCategory).not.toHaveBeenCalled();
    });
  });

  describe('the enforced world', () => {
    it('saves a rename with no file through the policy module, after the 404 read by the admin text', async () => {
      const h = await build('enforced');
      await h.service.updateCategory(
        UPPER,
        { name: 'Synthetic Renamed' },
        HQ_ACCESS,
      );
      expect(h.log).toEqual([
        `port.categoryToEdit ${UPPER}`,
        `metadata ${UPPER} {"name":"Synthetic Renamed"}`,
      ]);
    });

    it("answers 404 'Category not found' and saves nothing when the read finds no category", async () => {
      const h = await build('enforced');
      h.port.categoryToEdit.mockResolvedValueOnce(null);
      const failure = await rejectionOf(
        h.service.updateCategory(ID, { image: IMAGE }, HQ_ACCESS),
      );
      expect((failure as Error).message).toBe('Category not found');
      // The null replaced the logging stand-in for that one call.
      expect(h.port.categoryToEdit.mock.calls).toEqual([[ID]]);
      expect(h.log).toEqual([]);
    });

    it('commits an image and a rename in the media run: the active read, the reservation on the run session, the save by the revision read, the journal, all with a token bridged from that session', async () => {
      const h = await build('enforced');
      await h.service.updateCategory(
        UPPER,
        { name: 'Synthetic Renamed', image: IMAGE },
        HQ_ACCESS,
      );
      expect(h.log).toEqual([
        `port.categoryToEdit ${UPPER}`,
        'media write image',
        `port.activeCategoryInRun ${ID} tx(media session)`,
        `reserve ${UPPER} Synthetic Renamed the media session`,
        `port.saveCategoryAtRevision ${ID} 3 name,name_normalized,image,image_asset tx(media session)`,
        `journal [{"url":"${MEDIA}/old.png"}] tx(media session)`,
        'cleanup',
      ]);
      const set = h.port.saveCategoryAtRevision.mock.calls[0][2];
      expect(set).toEqual({
        name: 'Synthetic Renamed',
        name_normalized: 'synthetic renamed',
        image: `${MEDIA}/new-image.png`,
        image_asset: { url: `${MEDIA}/new-image.png` },
      });
    });

    it('hands the save the revision as the active read answered it (a text stays text) and journals each image it replaces, its asset first', async () => {
      const h = await build('enforced');
      h.port.activeCategoryInRun.mockResolvedValueOnce(
        category({ revision: '1', banner_asset: undefined, banner: 7 }),
      );
      await h.service.updateCategory(
        ID,
        { image: IMAGE, banner: BANNER },
        HQ_ACCESS,
      );
      expect(h.port.saveCategoryAtRevision.mock.calls[0][1]).toBe('1');
      expect(
        h.policyMediaCleanup.journalLegacyReplacements.mock.calls[0][0],
      ).toMatchObject({
        owner_type: 'category',
        owner_id: OID,
        reason: 'legacy-category-replaced',
        references: [`${MEDIA}/old.png`, 7],
      });
    });

    it("answers 404 'Category not found or inactive' when the active read finds none: no reservation, no save, no journal", async () => {
      const h = await build('enforced');
      h.port.activeCategoryInRun.mockResolvedValueOnce(null);
      const failure = await rejectionOf(
        h.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed', image: IMAGE },
          HQ_ACCESS,
        ),
      );
      expect(failure).toBeInstanceOf(NotFoundException);
      expect((failure as Error).message).toBe('Category not found or inactive');
      expect(
        h.categoryIntegrity.reserveLegacyCategoryRenameInSession,
      ).not.toHaveBeenCalled();
      expect(h.port.saveCategoryAtRevision).not.toHaveBeenCalled();
      expect(
        h.policyMediaCleanup.journalLegacyReplacements,
      ).not.toHaveBeenCalled();
    });

    it("answers 409 'Category changed; refresh and try again.' when the save by revision misses: no journal", async () => {
      const h = await build('enforced');
      h.port.saveCategoryAtRevision.mockResolvedValueOnce(null);
      const failure = await rejectionOf(
        h.service.updateCategory(ID, { image: IMAGE }, HQ_ACCESS),
      );
      expect(failure).toBeInstanceOf(ConflictException);
      expect((failure as Error).message).toBe(
        'Category changed; refresh and try again.',
      );
      expect(
        h.policyMediaCleanup.journalLegacyReplacements,
      ).not.toHaveBeenCalled();
    });

    it('lets a duplicate the save ends the run with leave the commit as it was thrown: no journal', async () => {
      const h = await build('enforced');
      const duplicate = new DuplicateKeyError(undefined, {
        cause: Object.assign(new Error('E11000'), { code: 11000 }),
      });
      h.port.saveCategoryAtRevision.mockRejectedValueOnce(duplicate);
      await expect(
        h.service.updateCategory(
          ID,
          { name: 'Synthetic Taken', image: IMAGE },
          HQ_ACCESS,
        ),
      ).rejects.toBe(duplicate);
      expect(
        h.policyMediaCleanup.journalLegacyReplacements,
      ).not.toHaveBeenCalled();
    });

    it('stops at a failed active read: no reservation, no save', async () => {
      const h = await build('enforced');
      const error = new Error('synthetic store failure');
      h.port.activeCategoryInRun.mockRejectedValueOnce(error);
      await expect(
        h.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed', image: IMAGE },
          HQ_ACCESS,
        ),
      ).rejects.toBe(error);
      expect(
        h.categoryIntegrity.reserveLegacyCategoryRenameInSession,
      ).not.toHaveBeenCalled();
      expect(h.port.saveCategoryAtRevision).not.toHaveBeenCalled();
    });

    it('rejects with a failed journal after the save', async () => {
      const h = await build('enforced');
      const error = new Error('synthetic journal failure');
      h.policyMediaCleanup.journalLegacyReplacements.mockRejectedValueOnce(
        error,
      );
      await expect(
        h.service.updateCategory(ID, { image: IMAGE }, HQ_ACCESS),
      ).rejects.toBe(error);
      expect(h.port.saveCategoryAtRevision).toHaveBeenCalledTimes(1);
    });

    it('logs nothing on these paths, the failures included: no Nest level, no console, no stream write', async () => {
      // Built first: Nest logs its own module start, which is not a path here.
      const legacy = await build('legacy');
      const enforced = await build('enforced');
      const capture = captureEveryLog();
      try {
        await legacy.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed' },
          HQ_ACCESS,
          ADMIN,
        );
        legacy.port.saveLegacyCategory.mockResolvedValueOnce({
          outcome: 'duplicate',
        });
        await legacy.service
          .updateCategory(ID, { name: 'Synthetic Taken' }, HQ_ACCESS)
          .catch(() => undefined);
        legacy.port.saveLegacyCategory.mockRejectedValueOnce(
          Object.assign(new Error('synthetic store failure planted'), {
            code: 50,
          }),
        );
        await legacy.service
          .updateCategory(ID, { name: 'Synthetic Renamed' }, HQ_ACCESS, ADMIN)
          .catch(() => undefined);
        await enforced.service.updateCategory(
          ID,
          { name: 'Synthetic Renamed', image: IMAGE },
          HQ_ACCESS,
        );
        enforced.port.saveCategoryAtRevision.mockResolvedValueOnce(null);
        await enforced.service
          .updateCategory(ID, { image: IMAGE }, HQ_ACCESS)
          .catch(() => undefined);
        enforced.port.activeCategoryInRun.mockRejectedValueOnce(
          new Error('synthetic store failure planted'),
        );
        await enforced.service
          .updateCategory(ID, { image: IMAGE }, HQ_ACCESS)
          .catch(() => undefined);
        expect(capture.calls).toStrictEqual([]);
        expect(capture.writes).toStrictEqual([]);
        expect(capture.dump()).not.toContain('synthetic store failure planted');
      } finally {
        capture.restore();
      }
    });

    it('reads the committed owner of a replayed request by the 24 hex characters, from the port', async () => {
      const h = await build('enforced');
      h.replayCommitted();
      const answer = await h.service.updateCategory(
        UPPER,
        { image: IMAGE },
        HQ_ACCESS,
      );
      expect(h.log).toEqual([
        `port.categoryToEdit ${UPPER}`,
        'media write image',
        `port.committedCategory ${ID}`,
        'cleanup',
      ]);
      expect((answer as Record<string, unknown>).banner).toBe(7);
    });
  });
});
