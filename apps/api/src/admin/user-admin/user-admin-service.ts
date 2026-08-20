import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import {
  CreateAdminDto,
  LoginAdminDto,
  RegisterAdminDto,
} from '../dto/create-admin.dto';
import { Model } from 'mongoose';
import { UserAdmin } from './schemas/user-admin.schema';
import { UpdateAdminDto } from '../dto/update-admin.dto';
import * as bcrypt from 'bcrypt';
import { AdminActivityService } from '../activity/admin-activity.service';
import { AdminActor } from '../activity/admin-activity.actor';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_WEB_SESSION_CHANNEL,
} from '../session/admin-session.service';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  HQ_ACCESS,
  presentAdminGeo,
  requireInviteAdminGeoScope,
} from '../scope/admin-geo-scope';
import { AdminRoleService } from '../roles/admin-role.service';
import { permissionsForAdminRole } from '../roles/built-in-admin-roles';

@Injectable()
export class UserAdminService {
  constructor(
    @InjectModel('UserAdmin') private readonly userAdmin: Model<UserAdmin>,
    private readonly jwtService: JwtService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminScope?: AdminScopeService,
    private readonly adminRoles?: AdminRoleService,
  ) {}

  async login(
    createUserAdminDto: LoginAdminDto,
  ): Promise<
    Omit<UserAdmin, 'password'> & { token: string; permissions: string[] }
  > {
    // Match on email only: usernames are not unique (invite flow derives
    // them from email local-parts), so a username lookup can resolve to the
    // wrong account (#374). $eq + String() pin the filter to literal string
    // equality so a crafted object payload can never become a Mongo operator.
    const user = await this.userAdmin
      .findOne({ email: { $eq: String(createUserAdminDto.email) } })
      .select('+password')
      .exec();

    if (!user) {
      // Use the same generic message to avoid leaking which emails exist.
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      createUserAdminDto.password,
      user.password,
    );

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }
    // Compatibility bearer for the current NextAuth-based web panel. The
    // guard still rehydrates role and session_version from Mongo on every
    // request; these signed fields support UI/NextAuth state, not authority.
    const payload = {
      sub: user._id,
      typ: ADMIN_ACCESS_TOKEN_TYPE,
      session_channel: ADMIN_WEB_SESSION_CHANNEL,
      email: user.email,
      username: user.username,
      role: user.role,
      session_version: user.session_version ?? 0,
    };
    const token = this.jwtService.sign(payload, {
      secret: process.env.JWT_ADMIN_SECRET,
      // "Keep me logged in" extends the token to 30 days; otherwise the 7-day
      // default (this overrides the JwtModule signOptions default explicitly).
      expiresIn: createUserAdminDto.rememberMe ? '30d' : '7d',
    });
    const access = this.adminScope
      ? await this.adminScope.resolveFromUser(user)
      : HQ_ACCESS;
    const permissions = this.adminRoles
      ? await this.adminRoles.permissionsForRole(user.role)
      : permissionsForAdminRole(user.role);
    return {
      ...this.withoutPassword(user),
      ...presentAdminGeo(access),
      token,
      permissions,
    };
  }

  async register(
    createUserAdminDto: RegisterAdminDto,
    actor: AdminActor,
  ): Promise<Omit<UserAdmin, 'password'>> {
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(
      createUserAdminDto.password,
      saltRounds,
    );
    const created = await this.userAdmin.create({
      ...createUserAdminDto,
      password: hashedPassword,
    });
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'admin_user.created',
      entity_type: 'admin_user',
      entity_id: String(created._id),
      summary: `Created admin user ${created.email || created.username}`,
      metadata: {
        email: created.email,
        role: created.role,
      },
    });
    return this.withoutPassword(created);
  }
  async create(
    createUserAdminDto: CreateAdminDto,
    actor: AdminActor,
  ): Promise<Omit<UserAdmin, 'password'>> {
    const created = await this.userAdmin.create(createUserAdminDto);
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'admin_user.updated',
      entity_type: 'admin_user',
      entity_id: String(created._id),
      summary: `Created admin user ${created.email || created.username}`,
      metadata: {
        email: created.email,
        role: created.role,
        change: 'created',
      },
    });
    return this.withoutPassword(created);
  }
  async findAll(): Promise<UserAdmin[]> {
    return this.userAdmin.find().exec();
  }

  async findOne(id: number): Promise<UserAdmin | null> {
    return this.userAdmin.findById(id).exec();
  }

  async update(
    id: number,
    updateUserAdminDto: UpdateAdminDto,
    actor: AdminActor,
  ): Promise<UserAdmin | null> {
    const previous = await this.userAdmin.findById(id).exec();
    const patch =
      updateUserAdminDto.scope !== undefined
        ? {
            ...updateUserAdminDto,
            scope: requireInviteAdminGeoScope(updateUserAdminDto.scope),
          }
        : updateUserAdminDto;
    const updated = await this.userAdmin
      .findByIdAndUpdate(id, patch, { returnDocument: 'after' })
      .exec();
    if (updated) {
      await this.adminActivity.append({
        actor_type: 'admin',
        actor_id: actor.id,
        actor_label: actor.label,
        action: 'admin_user.updated',
        entity_type: 'admin_user',
        entity_id: String(updated._id),
        summary: `Updated admin user ${updated.email || updated.username}`,
        metadata: {
          email: updated.email,
          role: updated.role,
          previous_role: previous?.role,
        },
      });
    }
    return updated;
  }

  async remove(id: number): Promise<any> {
    return this.userAdmin.deleteOne({ _id: id }).exec();
  }

  async findById(id: string): Promise<UserAdmin | null> {
    return this.userAdmin.findById(id).select('-password').exec();
  }

  private withoutPassword(
    user: UserAdmin & { toObject?: () => Record<string, unknown> },
  ): Omit<UserAdmin, 'password'> {
    const value =
      typeof user.toObject === 'function'
        ? user.toObject()
        : ({ ...user } as Record<string, unknown>);
    const { password: _password, ...safe } = value;
    return safe as Omit<UserAdmin, 'password'>;
  }
}
