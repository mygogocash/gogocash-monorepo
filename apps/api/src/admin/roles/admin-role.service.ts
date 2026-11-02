import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_RESERVED_ROLE_IDS,
  ADMIN_V2_ROLE_BUILT_IN_MESSAGE,
  ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH,
  ADMIN_V2_ROLE_DESCRIPTION_MESSAGE,
  ADMIN_V2_ROLE_IN_USE_MESSAGE,
  ADMIN_V2_ROLE_LABEL_MAX_LENGTH,
  ADMIN_V2_ROLE_LABEL_MESSAGE,
  ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE,
  ADMIN_V2_ROLE_NOT_FOUND_MESSAGE,
  ADMIN_V2_ROLE_PERMISSIONS_MESSAGE,
  type AdminV2Role,
  type AdminV2RoleCreateRequest,
  type AdminV2RoleDeleteResponse,
  type AdminV2RoleUpdateRequest,
} from '@gogocash/contracts';

import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { AdminRoleRecord } from './admin-role.schema';
import {
  BUILT_IN_ADMIN_ROLES,
  permissionsForAdminRole,
  presentBuiltInAdminRoles,
  toUiRoleId,
  type AdminRoleDef,
} from './built-in-admin-roles';

const CUSTOM_PERMISSION_SET = new Set<string>(ADMIN_V2_CUSTOM_ROLE_PERMISSIONS);
const RESERVED_ROLE_IDS = new Set<string>(
  ADMIN_V2_RESERVED_ROLE_IDS.map((id) => id.toLowerCase()),
);

function slugifyRoleLabel(label: string): string {
  return (
    label
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'role'
  );
}

function uniquePermissions(permissions: readonly string[]): string[] {
  return [...new Set(permissions)];
}

@Injectable()
export class AdminRoleService implements OnModuleInit {
  constructor(
    @InjectModel(AdminRoleRecord.name)
    private readonly roleModel: Model<AdminRoleRecord>,
    @Optional()
    @InjectModel(UserAdmin.name)
    private readonly userAdminModel?: Model<UserAdmin>,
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

  async list(): Promise<AdminV2Role[]> {
    const [rows, counts] = await Promise.all([
      this.roleModel.find().sort({ roleId: 1 }).lean().exec(),
      this.holderCountsByUiRole(),
    ]);
    const builtIn = presentBuiltInAdminRoles().map((role) =>
      this.withCount(role, counts),
    );
    const custom: AdminV2Role[] = [];
    for (const row of rows) {
      if (row.system) continue;
      custom.push(
        this.withCount(
          {
            id: row.roleId,
            label: row.label,
            description: row.description ?? '',
            system: false,
            permissions: [...(row.permissions ?? [])],
          },
          counts,
        ),
      );
    }
    custom.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return [...builtIn, ...custom];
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

  /** True when `roleId` is a non-system custom role in the catalog. */
  async existsCustomRole(roleId: string): Promise<boolean> {
    const id = roleId.trim();
    if (!id || RESERVED_ROLE_IDS.has(id.toLowerCase())) return false;
    const row = await this.roleModel
      .findOne({ roleId: id, system: false })
      .select({ _id: 1 })
      .lean()
      .exec();
    return Boolean(row);
  }

  async create(body: AdminV2RoleCreateRequest): Promise<AdminV2Role> {
    const label = this.requireLabel(body.label, false);
    const description = this.requireDescription(body.description, false);
    const permissions = this.requirePermissions(body.permissions, false);
    const baseId = slugifyRoleLabel(label);
    if (RESERVED_ROLE_IDS.has(baseId) || (await this.labelTaken(label))) {
      throw new ConflictException(ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE);
    }
    const roleId = await this.allocateRoleId(baseId);
    await this.roleModel.create({
      roleId,
      label,
      description,
      system: false,
      permissions,
    });
    return {
      id: roleId,
      label,
      description,
      system: false,
      permissions,
      adminCount: 0,
    };
  }

  async update(
    id: string,
    body: AdminV2RoleUpdateRequest,
  ): Promise<AdminV2Role> {
    const roleId = id.trim();
    const existing = await this.roleModel.findOne({ roleId }).lean().exec();
    if (!existing) {
      throw new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE);
    }
    if (existing.system) {
      throw new BadRequestException(ADMIN_V2_ROLE_BUILT_IN_MESSAGE);
    }

    const patch: {
      label?: string;
      description?: string;
      permissions?: string[];
    } = {};
    if (body.label !== undefined) {
      patch.label = this.requireLabel(body.label, true);
      if (await this.labelTaken(patch.label, roleId)) {
        throw new ConflictException(ADMIN_V2_ROLE_NAME_TAKEN_MESSAGE);
      }
    }
    if (body.description !== undefined) {
      patch.description = this.requireDescription(body.description, true);
    }
    if (body.permissions !== undefined) {
      patch.permissions = this.requirePermissions(body.permissions, true);
    }

    const updated = await this.roleModel
      .findOneAndUpdate(
        { roleId, system: false },
        { $set: patch },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (!updated) {
      throw new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE);
    }
    const counts = await this.holderCountsByUiRole();
    return this.withCount(
      {
        id: updated.roleId,
        label: updated.label,
        description: updated.description ?? '',
        system: false,
        permissions: [...(updated.permissions ?? [])],
      },
      counts,
    );
  }

  async remove(id: string): Promise<AdminV2RoleDeleteResponse> {
    const roleId = id.trim();
    const existing = await this.roleModel.findOne({ roleId }).lean().exec();
    if (!existing) {
      throw new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE);
    }
    if (existing.system) {
      throw new BadRequestException(ADMIN_V2_ROLE_BUILT_IN_MESSAGE);
    }
    const holders = await this.holdersForRole(roleId);
    if (holders > 0) {
      throw new ConflictException(ADMIN_V2_ROLE_IN_USE_MESSAGE);
    }
    const deleted = await this.roleModel
      .deleteOne({ roleId, system: false })
      .exec();
    if (deleted.deletedCount !== 1) {
      throw new NotFoundException(ADMIN_V2_ROLE_NOT_FOUND_MESSAGE);
    }
    return { ok: true, id: roleId };
  }

  private withCount(
    role: AdminRoleDef,
    counts: Map<string, number>,
  ): AdminV2Role {
    return {
      id: role.id,
      label: role.label,
      description: role.description,
      system: role.system,
      permissions: [...role.permissions],
      adminCount: counts.get(role.id) ?? 0,
    };
  }

  private async holderCountsByUiRole(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!this.userAdminModel) return counts;
    const rows = (await this.userAdminModel.aggregate([
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ])) as Array<{ _id?: string | null; count?: number }>;
    for (const row of rows) {
      const uiId = toUiRoleId(row._id);
      counts.set(uiId, (counts.get(uiId) ?? 0) + Number(row.count ?? 0));
    }
    return counts;
  }

  private async holdersForRole(roleId: string): Promise<number> {
    const counts = await this.holderCountsByUiRole();
    return counts.get(roleId) ?? 0;
  }

  private async labelTaken(label: string, exceptId?: string): Promise<boolean> {
    const wanted = label.trim().toLowerCase();
    const builtInHit = BUILT_IN_ADMIN_ROLES.some(
      (role) =>
        role.id !== exceptId && role.label.trim().toLowerCase() === wanted,
    );
    if (builtInHit) return true;
    const rows = await this.roleModel
      .find()
      .select({ roleId: 1, label: 1 })
      .lean()
      .exec();
    return rows.some(
      (row) =>
        row.roleId !== exceptId &&
        String(row.label ?? '')
          .trim()
          .toLowerCase() === wanted,
    );
  }

  private async allocateRoleId(baseId: string): Promise<string> {
    let id = baseId;
    let n = 2;
    while (await this.roleModel.exists({ roleId: id })) {
      id = `${baseId}_${n++}`;
    }
    return id;
  }

  private requireLabel(value: unknown, partial: boolean): string {
    if (partial && value === undefined) {
      throw new BadRequestException(ADMIN_V2_ROLE_LABEL_MESSAGE);
    }
    if (
      typeof value !== 'string' ||
      value.trim() === '' ||
      value.trim().length > ADMIN_V2_ROLE_LABEL_MAX_LENGTH
    ) {
      throw new BadRequestException(ADMIN_V2_ROLE_LABEL_MESSAGE);
    }
    return value.trim();
  }

  private requireDescription(value: unknown, _partial: boolean): string {
    if (value === undefined) return '';
    if (
      typeof value !== 'string' ||
      value.trim().length > ADMIN_V2_ROLE_DESCRIPTION_MAX_LENGTH
    ) {
      throw new BadRequestException(ADMIN_V2_ROLE_DESCRIPTION_MESSAGE);
    }
    return value.trim();
  }

  private requirePermissions(value: unknown, partial: boolean): string[] {
    if (partial && value === undefined) {
      throw new BadRequestException(ADMIN_V2_ROLE_PERMISSIONS_MESSAGE);
    }
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every(
        (permission) =>
          typeof permission === 'string' &&
          CUSTOM_PERMISSION_SET.has(permission),
      )
    ) {
      throw new BadRequestException(ADMIN_V2_ROLE_PERMISSIONS_MESSAGE);
    }
    return uniquePermissions(value as string[]);
  }
}
