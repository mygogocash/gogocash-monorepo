import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model } from 'mongoose';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import {
  audienceForOpsAlert,
  type OpsAlertAudienceRole,
} from './ops-alert-audience';
import type { OpsAlertEventKey } from './ops-alert-event.catalog';

/**
 * Both spellings of each tier.
 *
 * Invited admins carry the console vocabulary (`super_admin`, `admin`); older
 * and API-created accounts carry the API vocabulary (`superadmin`, `approver`).
 * `user-admin.schema.ts` maps between them for permission checks; matching only
 * one spelling here would silently drop half the recipients, and the symptom
 * would be an alert that simply never arrived.
 */
const ROLE_SPELLINGS: Record<OpsAlertAudienceRole, readonly string[]> = {
  superadmin: ['superadmin', 'super_admin'],
  approver: ['approver', 'admin'],
  // #3113: one spelling in both vocabularies.
  accountant: ['accountant'],
};

/** Deliberately the same shape the transport already validates against. */
const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface AdminRow {
  email?: string;
  role?: string;
}

/**
 * Resolves who receives an ops alert.
 *
 * The shared ops mailbox is a FLOOR, not a fallback: it is copied on every
 * alert regardless of what the role lookup returns, including when the lookup
 * throws. An alert lost to a database problem is the worst failure available to
 * a system whose entire job is telling somebody that something needs attention
 * — and it would look exactly like working software.
 *
 * Roles are resolved LIVE rather than from a configured list, so promoting or
 * removing an admin changes who is paged with no second place to edit.
 */
@Injectable()
export class OpsAlertRecipientsService {
  private readonly logger = new Logger(OpsAlertRecipientsService.name);

  constructor(
    @InjectModel(UserAdmin.name)
    private readonly adminModel: Model<UserAdmin>,
  ) {}

  async recipientsFor(
    event: OpsAlertEventKey,
    sharedMailbox: string,
  ): Promise<string[]> {
    const shared = sharedMailbox.trim();
    // Case-insensitive dedupe keyed on the lowercased address, while the FIRST
    // spelling seen is what actually gets sent — addresses are displayed back
    // to operators, and silently lowercasing someone's address is a change they
    // did not ask for.
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (raw: string | undefined) => {
      const value = (raw ?? '').trim();
      if (!LOOKS_LIKE_EMAIL.test(value)) return;
      const key = value.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(value);
    };

    add(shared);

    try {
      const roles = audienceForOpsAlert(event).flatMap(
        (role) => ROLE_SPELLINGS[role],
      );
      const rows = (await this.adminModel
        .find({ role: mongoose.trusted({ $in: roles }) })
        .select({ _id: 0, email: 1, role: 1 })
        .lean()) as unknown as AdminRow[];

      for (const row of rows) add(row.email);
    } catch (error) {
      // The floor holds. Log the gap rather than losing the alert.
      this.logger.warn(
        `Could not resolve role recipients for ${event}; sending to the shared mailbox only: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    return out;
  }
}
