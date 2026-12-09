import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';

import {
  AdminEmailRosterPort,
  type AdminEmailRosterRow,
} from './admin-email-roster.port';

/**
 * `AdminEmailRosterPort` on MongoDB, the `useradmins` collection (#6400
 * Part 24b). The admin module owns the collection; this module reads it in
 * its own adapter (#6402 question 2, option A). The query is the one
 * `AdminEmailsService.opsRouting` sent on main.
 */
@Injectable()
export class MongoAdminEmailRosterAdapter extends AdminEmailRosterPort {
  constructor(
    @InjectModel(UserAdmin.name)
    private readonly adminModel: Model<UserAdmin>,
  ) {
    super();
  }

  async listOpsRoutingAdmins(
    roles: readonly string[],
  ): Promise<AdminEmailRosterRow[]> {
    return (await this.adminModel
      .find({ role: { $in: [...roles] } })
      .select({ _id: 0, email: 1, role: 1 })
      .lean()) as unknown as AdminEmailRosterRow[];
  }
}

/** The admin email roster port, on MongoDB, for a module's providers. */
export const ADMIN_EMAIL_ROSTER_PORT_PROVIDER: Provider = {
  provide: AdminEmailRosterPort,
  useClass: MongoAdminEmailRosterAdapter,
};
