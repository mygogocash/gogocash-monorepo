import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Logger,
  SetMetadata,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';
import { IS_PUBLIC_KEY } from './public.decorator';
import { USER_ADMIN_COLLECTION } from './user-admin/schemas/user-admin.schema';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_MCP_SESSION_CHANNEL,
  ADMIN_WEB_SESSION_CHANNEL,
  type AdminSessionChannel,
} from './session/admin-session.service';
import {
  adminMcpSessionGeneration,
  isAdminMcpSessionEnabled,
  isAdminMcpWritesEnabled,
} from './session/admin-mcp-session';
import { ADMIN_MCP_READ_KEY, ADMIN_MCP_WRITE_KEY } from './admin-mcp-write';

export const ADMIN_READ_OPERATION_KEY = 'admin_read_operation';
export const ADMIN_WRITE_OPERATION_KEY = 'admin_write_operation';
export const ADMIN_MCP_WRITES_DISABLED_CODE = 'ADMIN_MCP_WRITES_DISABLED';
export const ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE =
  'ADMIN_MCP_WRITE_NOT_ALLOWLISTED';
export const ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE =
  'ADMIN_MCP_READ_NOT_ALLOWLISTED';

/** Marks a non-GET compatibility route as semantically read-only. */
export const AdminReadOperation = () =>
  SetMetadata(ADMIN_READ_OPERATION_KEY, true);

/** Marks a legacy GET/HEAD/OPTIONS route as semantically mutating. */
export const AdminWriteOperation = () =>
  SetMetadata(ADMIN_WRITE_OPERATION_KEY, true);

type AdminTokenClaims = {
  sub?: unknown;
  typ?: unknown;
  session_channel?: unknown;
  email?: unknown;
  username?: unknown;
  role?: unknown;
  session_version?: unknown;
  session_generation?: unknown;
  [key: string]: unknown;
};

@Injectable()
export class AuthAdminGuard implements CanActivate {
  private readonly logger = new Logger(AuthAdminGuard.name);

  constructor(
    private jwtService: JwtService,
    private readonly reflector: Reflector,
    @InjectConnection() private readonly connection: Connection,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Routes opt out of admin auth with @Public() (login, token-based
    // invite/reset). Applied here so the class-level guard fails CLOSED for
    // everything else.
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const authHeader = request.headers.authorization;
    // console.log('authHeader', request.headers);
    // @TODO YUI GUARD ADMIN
    // console.log('headers', request);
    // const adminToken = request.headers['x-admin-token']; // ดึง Token จาก Header
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('token not found');
    }
    const token = authHeader.substring(7);
    let decoded: AdminTokenClaims;
    try {
      decoded = this.jwtService.verify<AdminTokenClaims>(token, {
        secret: process.env.JWT_ADMIN_SECRET,
      });
    } catch (error: any) {
      // Client never sees the raw verify error (it could fingerprint the JWT
      // library / secret format). Keep the reason at debug level for ops
      // diagnosability without spamming default logs on repeated failures.
      this.logger.debug(
        `Admin token verification failed: ${error?.message ?? 'unknown error'}`,
      );
      throw new UnauthorizedException(
        'Your admin session has expired. Please sign in again.',
      );
    }

    // Only the explicit access-token type may authorize a request. Older
    // bearers state neither a type nor a channel, so they cannot be told apart
    // from credentials minted for a retired client. The one-time migration
    // cost is an admin re-login.
    if (decoded.typ !== ADMIN_ACCESS_TOKEN_TYPE) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    // Any other channel is refused, including the retired `native` one.
    if (
      decoded.session_channel !== ADMIN_WEB_SESSION_CHANNEL &&
      decoded.session_channel !== ADMIN_MCP_SESSION_CHANNEL
    ) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }
    const sessionChannel: AdminSessionChannel = decoded.session_channel;

    if (sessionChannel === ADMIN_MCP_SESSION_CHANNEL) {
      const generation = adminMcpSessionGeneration();
      if (
        !isAdminMcpSessionEnabled() ||
        typeof decoded.session_generation !== 'string' ||
        decoded.session_generation !== generation
      ) {
        throw new UnauthorizedException(
          'Admin MCP sessions are currently disabled or expired.',
        );
      }
    }

    const subject =
      typeof decoded.sub === 'string'
        ? decoded.sub.trim()
        : String(decoded.sub ?? '');
    if (!Types.ObjectId.isValid(subject)) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    let admin: {
      _id: Types.ObjectId;
      email?: string;
      username?: string;
      role?: string;
      session_version?: number;
      scope?: unknown;
    } | null;
    try {
      admin = await this.connection
        .collection<{
          _id: Types.ObjectId;
          email?: string;
          username?: string;
          role?: string;
          session_version?: number;
          scope?: unknown;
        }>(USER_ADMIN_COLLECTION)
        .findOne(
          { _id: new Types.ObjectId(subject) },
          {
            projection: {
              email: 1,
              username: 1,
              role: 1,
              session_version: 1,
              scope: 1,
            },
          },
        );
    } catch (error: unknown) {
      this.logger.error(
        `Admin session lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      throw new ServiceUnavailableException(
        'Admin session verification is temporarily unavailable.',
      );
    }
    if (!admin) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    const tokenSessionVersion = decoded.session_version ?? 0;
    const currentSessionVersion = admin.session_version ?? 0;
    if (
      typeof tokenSessionVersion !== 'number' ||
      !Number.isSafeInteger(tokenSessionVersion) ||
      tokenSessionVersion < 0 ||
      tokenSessionVersion !== currentSessionVersion
    ) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    // The database is authoritative. A role change or deletion takes effect on
    // the very next request even when the signed token has days left to live.
    request['user'] = {
      ...decoded,
      sub: String(admin._id),
      email: admin.email,
      username: admin.username,
      role: admin.role,
      session_version: currentSessionVersion,
      scope: admin.scope,
    };

    this.assertOperationAllowed(
      context,
      String(request.method ?? ''),
      sessionChannel,
    );
    return true;
  }

  private assertOperationAllowed(
    context: ExecutionContext,
    method: string,
    sessionChannel: AdminSessionChannel,
  ): void {
    const safeMethod = new Set(['GET', 'HEAD', 'OPTIONS']).has(
      method.toUpperCase(),
    );
    const declaredRead = this.reflector.getAllAndOverride<boolean>(
      ADMIN_READ_OPERATION_KEY,
      [context.getHandler(), context.getClass()],
    );
    const declaredWrite = this.reflector.getAllAndOverride<boolean>(
      ADMIN_WRITE_OPERATION_KEY,
      [context.getHandler(), context.getClass()],
    );
    // Semantic write metadata deliberately wins over both the HTTP verb and a
    // conflicting read annotation. A number of legacy break-glass endpoints
    // are GETs even though they award points or advance conversion state.
    const readOnly =
      declaredWrite !== true && (safeMethod || declaredRead === true);

    if (sessionChannel === ADMIN_MCP_SESSION_CHANNEL && readOnly) {
      const allowlisted = this.reflector.getAllAndOverride<boolean>(
        ADMIN_MCP_READ_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (allowlisted !== true) {
        throw new ForbiddenException({
          statusCode: 403,
          code: ADMIN_MCP_READ_NOT_ALLOWLISTED_CODE,
          message: 'This admin MCP read is not allowlisted.',
        });
      }
    }

    if (
      sessionChannel === ADMIN_MCP_SESSION_CHANNEL &&
      !readOnly &&
      !isAdminMcpWritesEnabled()
    ) {
      throw new ForbiddenException({
        statusCode: 403,
        code: ADMIN_MCP_WRITES_DISABLED_CODE,
        message: 'Admin MCP writes are currently disabled.',
      });
    }

    if (sessionChannel === ADMIN_MCP_SESSION_CHANNEL && !readOnly) {
      const allowlisted = this.reflector.getAllAndOverride<boolean>(
        ADMIN_MCP_WRITE_KEY,
        [context.getHandler(), context.getClass()],
      );
      if (allowlisted !== true) {
        throw new ForbiddenException({
          statusCode: 403,
          code: ADMIN_MCP_WRITE_NOT_ALLOWLISTED_CODE,
          message: 'This admin MCP write is not allowlisted.',
        });
      }
    }
  }
}
