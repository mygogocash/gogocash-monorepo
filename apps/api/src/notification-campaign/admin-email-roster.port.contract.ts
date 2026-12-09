import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  AdminEmailRosterPort,
  AdminEmailRosterRow,
} from './admin-email-roster.port';

/**
 * The contract every `AdminEmailRosterPort` adapter keeps (#6400 Part 24b).
 * The MongoDB adapter runs it on a real replica set
 * (`admin-email-roster.port.contract.mongo.spec.ts`) and, in CI, over the
 * in-memory collections (`admin-email-roster.port.contract.fake.spec.ts`).
 */
export interface AdminEmailRosterContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): AdminEmailRosterPort;
  /** Empties the admins. */
  reset(): Promise<void>;
  /** Stores admins exactly as given, outside the port, with no schema default. */
  storeAdmins(...rows: Array<Record<string, unknown>>): Promise<void>;
  /** A port whose database fails every read. */
  brokenPort(): AdminEmailRosterPort;
  /** True for the error the broken port's store raises. */
  isStoreDownError(error: unknown): boolean;
  /** False when the store column forces string emails (`user_admins.email text`). */
  supportsNonStringEmail?: boolean;
  /** False when the store enforces a unique index on `email`. */
  supportsDuplicateEmails?: boolean;
}

const ROUTED = ['superadmin', 'accountant'] as const;

/** An admin with fields the roster read must never answer. */
function admin(email: unknown, role: unknown): Record<string, unknown> {
  const row: Record<string, unknown> = {
    _id: new Types.ObjectId(),
    email,
    role,
    username: 'not-read',
    password: 'not-a-real-hash',
    country_codes: ['TH'],
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
}

/** Rows in a stable order: the port promises none. */
const sorted = (rows: AdminEmailRosterRow[]) =>
  [...rows].sort((a, b) =>
    `${String(a.role)}|${String(a.email)}`.localeCompare(
      `${String(b.role)}|${String(b.email)}`,
    ),
  );

export function describeAdminEmailRosterPortContract(
  name: string,
  harness: () => AdminEmailRosterContractHarness,
): void {
  describe(`AdminEmailRosterPort contract: ${name}`, () => {
    let h: AdminEmailRosterContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('listOpsRoutingAdmins answers the email and role of each admin whose role is listed, and no other field, the id included', async () => {
      await h.storeAdmins(
        admin('root@example.test', 'superadmin'),
        admin('books@example.test', 'accountant'),
        admin('viewer@example.test', 'viewer'),
        admin('ops@example.test', 'admin'),
      );
      const rows = await h.port().listOpsRoutingAdmins(ROUTED);
      expectPlainRow(rows);
      expect(sorted(rows)).toEqual([
        { email: 'books@example.test', role: 'accountant' },
        { email: 'root@example.test', role: 'superadmin' },
      ]);
    });

    it('listOpsRoutingAdmins answers an email that is not a string as stored, and a missing one as absent', async () => {
      if (h.supportsNonStringEmail === false) {
        await h.storeAdmins(admin(undefined, 'accountant'));
        expect(sorted(await h.port().listOpsRoutingAdmins(ROUTED))).toEqual([
          { role: 'accountant' },
        ]);
        return;
      }
      await h.storeAdmins(
        admin(42, 'superadmin'),
        admin(undefined, 'accountant'),
      );
      expect(sorted(await h.port().listOpsRoutingAdmins(ROUTED))).toEqual([
        { role: 'accountant' },
        { email: 42, role: 'superadmin' },
      ]);
    });

    it('listOpsRoutingAdmins answers every admin of a listed role, a repeated address included', async () => {
      if (h.supportsDuplicateEmails === false) {
        await h.storeAdmins(
          admin('root@example.test', 'superadmin'),
          admin('ROOT@example.test', 'superadmin'),
        );
        expect(await h.port().listOpsRoutingAdmins(ROUTED)).toHaveLength(2);
        return;
      }
      await h.storeAdmins(
        admin('root@example.test', 'superadmin'),
        admin('ROOT@example.test', 'superadmin'),
        admin('root@example.test', 'superadmin'),
      );
      expect(await h.port().listOpsRoutingAdmins(ROUTED)).toHaveLength(3);
    });

    it('listOpsRoutingAdmins answers no rows for an empty role list', async () => {
      await h.storeAdmins(admin('root@example.test', 'superadmin'));
      await expect(h.port().listOpsRoutingAdmins([])).resolves.toEqual([]);
    });

    it('listOpsRoutingAdmins throws the store failure, and never answers an empty roster for it', async () => {
      await h.storeAdmins(admin('root@example.test', 'superadmin'));
      await expect(
        h.port().listOpsRoutingAdmins(ROUTED),
      ).resolves.not.toBeUndefined();
      let caught: unknown = undefined;
      let answered = false;
      try {
        await h.brokenPort().listOpsRoutingAdmins(ROUTED);
        answered = true;
      } catch (error) {
        caught = error;
      }
      expect(answered).toBe(false);
      expect(h.isStoreDownError(caught)).toBe(true);
    });
  });
}
