import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  CreateAdminDto,
  LoginAdminDto,
  RegisterAdminDto,
} from '../dto/create-admin.dto';
import { TransactionPort } from 'src/data-access/transaction.port';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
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
  HQ_SCOPE,
  assertActorCanInvite,
  presentAdminGeo,
  requireInviteAdminGeoScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminRoleService } from '../roles/admin-role.service';
import { permissionsForAdminRole } from '../roles/built-in-admin-roles';
import { isWithinBcryptPasswordBytes } from '../dto/admin-auth.dto';
import { AdminLoginLockout } from './admin-login-lockout';
import {
  AdminAccountsPort,
  type AdminAccountDelete,
  type AdminAccountRow,
} from './admin-accounts.port';

@Injectable()
export class UserAdminService {
  constructor(
    // #6402 Part 14: the admin accounts store, behind the data-access layer.
    private readonly accounts: AdminAccountsPort,
    private readonly jwtService: JwtService,
    private readonly adminActivity: AdminActivityService,
    // Runs `changeOwnPassword`'s writes in one transaction.
    private readonly transactions?: TransactionPort,
    private readonly adminScope?: AdminScopeService,
    private readonly adminRoles?: AdminRoleService,
    // Provided by AdminModule, so Nest refuses to boot without it; optional
    // only so unit tests can build the service positionally.
    private readonly loginLockout?: AdminLoginLockout,
  ) {}

  /**
   * `clientKey` is RateLimitGuard's client identity for this request
   * (`rateLimitClientKey`). Callers without one share a single streak.
   */
  async login(
    createUserAdminDto: LoginAdminDto,
    clientKey = 'unknown-client',
  ): Promise<
    Omit<UserAdmin, 'password'> & { token: string; permissions: string[] }
  > {
    // FE-1: reserve this attempt against the (account, client) and account
    // backoffs before any lookup or bcrypt work. Throws a 429 while either is
    // backed off.
    await this.loginLockout?.reserveAttempt(
      createUserAdminDto.email,
      clientKey,
    );

    // Match on email only: usernames are not unique (invite flow derives
    // them from email local-parts), so a username lookup can resolve to the
    // wrong account (#374). $eq + String() pin the filter to literal string
    // equality so a crafted object payload can never become a Mongo operator.
    const user = await this.accounts.findAdminForSignIn(
      String(createUserAdminDto.email),
    );

    if (!user) {
      // Use the same generic message to avoid leaking which emails exist.
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      createUserAdminDto.password,
      user.password as string,
    );

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }
    await this.loginLockout?.recordSuccess(createUserAdminDto.email, clientKey);
    return this.buildWebLoginResponse(
      user,
      Boolean(createUserAdminDto.rememberMe),
    );
  }

  /**
   * Mints a web admin session only for an already-whitelisted account whose
   * email was proved by a verified Cloudflare Access JWT. Never creates users.
   */
  async loginByAccessEmail(
    email: string,
  ): Promise<
    Omit<UserAdmin, 'password'> & { token: string; permissions: string[] }
  > {
    const normalized = String(email).trim().toLowerCase();
    let matches: AdminAccountRow[] = [];
    if (normalized) {
      if (this.accounts.findAdminsByEmailIgnoreCase) {
        matches = await this.accounts.findAdminsByEmailIgnoreCase(normalized);
      } else {
        const exact = await this.accounts.findAdminByEmail(normalized);
        if (exact) matches = [exact];
      }
    }
    if (matches.length > 1) {
      throw new ForbiddenException({
        code: 'ADMIN_ACCESS_NOT_WHITELISTED',
        canRequestAccess: false,
        message:
          'Multiple admin accounts match this Google email. Ask a Super Admin to resolve the duplicate.',
      });
    }
    const user = matches[0] ?? null;
    if (!user || user._id == null) {
      throw new ForbiddenException({
        code: 'ADMIN_ACCESS_NOT_WHITELISTED',
        canRequestAccess:
          resolveDataStoreConfig(process.env).store === 'postgres',
        message: 'This Google account is not whitelisted for GoGoCash Admin.',
      });
    }
    return this.buildWebLoginResponse(user, false);
  }

  private async buildWebLoginResponse(
    user: AdminAccountRow,
    rememberMe: boolean,
  ): Promise<
    Omit<UserAdmin, 'password'> & { token: string; permissions: string[] }
  > {
    // Compatibility bearer for the current NextAuth-based web panel. The
    // guard still rehydrates role and session_version from the admin store on
    // every request; these signed fields support UI/NextAuth state, not
    // authority.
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
      expiresIn: rememberMe ? '30d' : '7d',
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
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<Omit<UserAdmin, 'password'>> {
    // The register body carries no scope, so the account it creates is HQ.
    // A missing stored scope also reads as HQ, so a country or region actor
    // creating one would hand out every market. Same guard as an invite: only
    // an actor allowed to assign HQ may create an HQ account.
    assertActorCanInvite(access, HQ_SCOPE);
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(
      createUserAdminDto.password,
      saltRounds,
    );
    const created = await this.accounts.createAdmin(
      {
        ...createUserAdminDto,
        password: hashedPassword,
        scope: HQ_SCOPE,
      },
      null,
    );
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
    const created = await this.accounts.createAdmin(createUserAdminDto, null);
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
  async findAll(): Promise<AdminAccountRow[]> {
    return this.accounts.listAdmins();
  }

  async findOne(id: number): Promise<AdminAccountRow | null> {
    return this.accounts.findAdminById(id);
  }

  async update(
    id: number,
    updateUserAdminDto: UpdateAdminDto,
    actor: AdminActor,
  ): Promise<AdminAccountRow | null> {
    const previous = await this.accounts.findAdminById(id);
    // #5650: each region id is lower-cased and must name a region that exists.
    const patch =
      updateUserAdminDto.scope !== undefined
        ? {
            ...updateUserAdminDto,
            scope: requireInviteAdminGeoScope(
              updateUserAdminDto.scope,
              await this.adminScope?.listRegions(),
            ),
          }
        : updateUserAdminDto;
    const updated = await this.accounts.updateAdmin(id, patch);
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

  async remove(id: number): Promise<AdminAccountDelete> {
    return this.accounts.deleteAdmin(id);
  }

  /**
   * One admin by id, as plain data without the password. Callers spread it,
   * and a spread Mongoose document nests every field under `_doc` (#5112).
   */
  async findById(id: string): Promise<Omit<UserAdmin, 'password'> | null> {
    const user = await this.accounts.findAdminById(id);
    return user ? this.withoutPassword(user) : null;
  }

  /**
   * Lookup used by MCP Access-JWT exchange. Email is already normalised
   * (trim + lowercase) by the Access verifier. $eq + String() so a crafted
   * object payload cannot become a Mongo operator — same pin as login.
   */
  async findByEmail(
    email: string,
  ): Promise<(Omit<UserAdmin, 'password'> & { _id: unknown }) | null> {
    const user = await this.accounts.findAdminByEmail(String(email));
    if (!user) return null;
    const safe = this.withoutPassword(user);
    return { ...safe, _id: user._id };
  }

  async updateOwnProfile(
    id: string,
    username: string,
    actor: AdminActor,
  ): Promise<Omit<UserAdmin, 'password'>> {
    const trimmed = username.trim();
    if (trimmed.length < 2 || trimmed.length > 80) {
      throw new BadRequestException(
        'Display name must be between 2 and 80 characters',
      );
    }
    const previous = await this.accounts.findAdminById(id);
    if (!previous) {
      throw new NotFoundException('Admin profile not found');
    }
    const updated = await this.accounts.renameAdmin(id, trimmed);
    if (!updated) {
      throw new NotFoundException('Admin profile not found');
    }
    await this.adminActivity.append({
      actor_type: 'admin',
      actor_id: actor.id,
      actor_label: actor.label,
      action: 'admin_user.profile_updated',
      entity_type: 'admin_user',
      entity_id: String(updated._id),
      summary: `Updated display name for admin user ${updated.email || trimmed}`,
      metadata: {
        email: updated.email,
        previous_username: previous.username,
        username: updated.username,
      },
    });
    return this.withoutPassword(updated);
  }

  async changeOwnPassword(
    id: string,
    currentPassword: string,
    newPassword: string,
    actor: AdminActor,
  ): Promise<{ message: string }> {
    if (currentPassword === newPassword) {
      throw new BadRequestException(
        'New password must be different from the current password',
      );
    }
    if (
      !isWithinBcryptPasswordBytes(currentPassword) ||
      !isWithinBcryptPasswordBytes(newPassword)
    ) {
      throw new BadRequestException('Password must be at most 72 bytes');
    }
    const user = await this.accounts.findAdminWithPasswordById(id);
    if (!user) {
      throw new NotFoundException('Admin profile not found');
    }
    const isPasswordValid = await bcrypt.compare(
      currentPassword,
      user.password as string,
    );
    if (!isPasswordValid) {
      throw new BadRequestException('Current password is incorrect');
    }
    if (!this.transactions) {
      throw new Error(
        'Mongo connection is required to change an admin password',
      );
    }
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const sessionVersion =
      typeof user.session_version === 'number' &&
      Number.isSafeInteger(user.session_version) &&
      user.session_version >= 0
        ? user.session_version
        : 0;
    await this.transactions.run(async (tx) => {
      const result = await this.accounts.changeAdminPassword(
        { id, sessionVersion, passwordHash: hashedPassword },
        tx,
      );
      if (result.matchedCount !== 1) {
        throw new NotFoundException('Admin profile not found');
      }
      await this.adminActivity.appendRequiredInTx(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'admin_user.password_changed',
          entity_type: 'admin_user',
          entity_id: id,
          summary: `Changed password for admin user ${user.email || actor.label}`,
          metadata: { email: user.email },
        },
        tx,
      );
    });
    return { message: 'Password updated. Please sign in again.' };
  }

  /** The port's plain row as callers get it: without the password hash. */
  private withoutPassword(user: AdminAccountRow): Omit<UserAdmin, 'password'> {
    const { password: _password, ...safe } = user as Record<string, unknown>;
    return safe as unknown as Omit<UserAdmin, 'password'>;
  }
}
