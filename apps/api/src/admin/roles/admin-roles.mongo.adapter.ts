import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord } from './admin-role.schema';
import {
  AdminRolesPort,
  type AdminBuiltInRoleSeed,
  type AdminCustomRolePatch,
  type AdminNewCustomRole,
  type AdminRoleHolderCount,
  type AdminRoleLabelRow,
  type AdminRoleRow,
} from './admin-roles.port';
import { PostgresAdminRolesAdapter } from './admin-roles.postgres.adapter';

/**
 * `AdminRolesPort` on MongoDB (#6402 Part 18): the same queries
 * `AdminRoleService` made on the catalog model and the admin accounts model,
 * call for call. The reads return the query's own promise (no `async`), so a
 * caller that starts two of them together sends them in the order it did
 * before the move. The admin accounts model is optional, as it was on the
 * service: without it the holder counts are empty.
 */
@Injectable()
export class MongoAdminRolesAdapter extends AdminRolesPort {
  constructor(
    @InjectModel(AdminRoleRecord.name)
    private readonly roleModel: Model<AdminRoleRecord>,
    @Optional()
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel?: Model<UserAdmin>,
  ) {
    super();
  }

  async upsertBuiltInRole(role: AdminBuiltInRoleSeed): Promise<void> {
    await this.roleModel
      .updateOne(
        { roleId: role.roleId },
        {
          $set: {
            roleId: role.roleId,
            label: role.label,
            description: role.description,
            system: true,
            permissions: [...role.permissions],
          },
        },
        { upsert: true },
      )
      .exec();
  }

  listRoles(): Promise<AdminRoleRow[]> {
    return this.roleModel.find().sort({ roleId: 1 }).lean().exec();
  }

  findCustomRole(roleId: string): Promise<AdminRoleRow | null> {
    return this.roleModel.findOne({ roleId, system: false }).lean().exec();
  }

  async customRoleExists(roleId: string): Promise<boolean> {
    const row = await this.roleModel
      .findOne({ roleId, system: false })
      .select({ _id: 1 })
      .lean()
      .exec();
    return Boolean(row);
  }

  findRole(roleId: string): Promise<AdminRoleRow | null> {
    return this.roleModel.findOne({ roleId }).lean().exec();
  }

  listRoleLabels(): Promise<AdminRoleLabelRow[]> {
    return this.roleModel.find().select({ roleId: 1, label: 1 }).lean().exec();
  }

  async roleIdTaken(roleId: string): Promise<boolean> {
    return Boolean(await this.roleModel.exists({ roleId }));
  }

  async insertCustomRole(
    role: AdminNewCustomRole,
    tx: TransactionToken,
  ): Promise<void> {
    try {
      await this.roleModel.create(
        [
          {
            roleId: role.roleId,
            label: role.label,
            description: role.description,
            system: false,
            permissions: role.permissions,
          },
        ],
        { session: mongoSessionOf(tx) },
      );
    } catch (error) {
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  async updateCustomRole(
    roleId: string,
    patch: AdminCustomRolePatch,
    tx: TransactionToken,
  ): Promise<AdminRoleRow | null> {
    // The patch never sets the role id, so the unique fence cannot refuse it.
    return this.roleModel
      .findOneAndUpdate(
        { roleId, system: false },
        { $set: patch },
        { returnDocument: 'after', session: mongoSessionOf(tx) },
      )
      .lean()
      .exec();
  }

  async deleteCustomRole(
    roleId: string,
    tx: TransactionToken,
  ): Promise<boolean> {
    const deleted = await this.roleModel
      .deleteOne({ roleId, system: false }, { session: mongoSessionOf(tx) })
      .exec();
    return deleted.deletedCount === 1;
  }

  countHoldersByRole(): PromiseLike<AdminRoleHolderCount[]> {
    if (!this.userAdminModel) return Promise.resolve([]);
    return this.userAdminModel.aggregate<AdminRoleHolderCount>([
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]);
  }
}

/** The roles port for `AdminRoleModule`'s providers. */
export const ADMIN_ROLES_PORT_PROVIDER: Provider = {
  provide: AdminRolesPort,
  useFactory: (
    pool?: Pool | null,
    roleModel?: Model<AdminRoleRecord>,
    userAdminModel?: Model<UserAdmin>,
  ): AdminRolesPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminRolesAdapter(pool);
    }
    if (!roleModel) {
      throw new Error('AdminRoleRecord model is missing for AdminRolesPort');
    }
    return new MongoAdminRolesAdapter(roleModel, userAdminModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(AdminRoleRecord.name), optional: true },
    { token: getModelToken(UserAdmin.name), optional: true },
  ],
};
