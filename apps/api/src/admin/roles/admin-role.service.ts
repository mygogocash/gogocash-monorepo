import { Injectable, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AdminRoleRecord } from './admin-role.schema';
import {
  BUILT_IN_ADMIN_ROLES,
  permissionsForAdminRole,
  presentBuiltInAdminRoles,
  toUiRoleId,
  type AdminRoleDef,
} from './built-in-admin-roles';

@Injectable()
export class AdminRoleService implements OnModuleInit {
  constructor(
    @InjectModel(AdminRoleRecord.name)
    private readonly roleModel: Model<AdminRoleRecord>,
  ) {}

  async onModuleInit(): Promise<void> {
    for (const role of BUILT_IN_ADMIN_ROLES) {
      await this.roleModel
        .updateOne(
          { roleId: role.id },
          {
            $set: {
              roleId: role.id,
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
  }

  async list(): Promise<AdminRoleDef[]> {
    const rows = await this.roleModel.find().sort({ roleId: 1 }).lean().exec();
    const byId = new Map<string, AdminRoleDef>();
    for (const role of presentBuiltInAdminRoles()) {
      byId.set(role.id, role);
    }
    for (const row of rows) {
      if (row.system) continue;
      byId.set(row.roleId, {
        id: row.roleId,
        label: row.label,
        description: row.description ?? '',
        system: false,
        permissions: [...(row.permissions ?? [])],
      });
    }
    return [...byId.values()];
  }

  async permissionsForRole(role: string | null | undefined): Promise<string[]> {
    const id = toUiRoleId(role);
    const custom = await this.roleModel
      .findOne({ roleId: id, system: false })
      .lean()
      .exec();
    if (custom) return [...(custom.permissions ?? [])];
    return permissionsForAdminRole(role);
  }
}
