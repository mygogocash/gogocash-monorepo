import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FirebaseAuthGuard, readSessionVersion } from './firebase-auth.guard';

/**
 * Never-rejects auth for public telemetry routes.
 *
 * Composes {@link FirebaseAuthGuard} (injected for DI parity with protected
 * routes) but uses **backend-JWT-only** verification on this path: a present
 * Authorization bearer is checked with `jwtService.verify` against
 * `JWT_SECRET`. Garbage / Firebase ID tokens are treated as anonymous — we do
 * **not** call Firebase JWKS verification on a high-frequency public route.
 */
@Injectable()
export class OptionalFirebaseAuthGuard implements CanActivate {
  constructor(
    private readonly firebaseAuthGuard: FirebaseAuthGuard,
    private readonly jwtService: JwtService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];

    if (type !== 'Bearer' || !token) {
      return true;
    }

    try {
      const decoded = this.jwtService.verify(token, {
        secret: process.env.JWT_SECRET,
      });
      // Access tokens carry no `typ`. Refresh / OTP / future kinds stay guest.
      if (decoded?.typ !== undefined && decoded?.typ !== null) {
        return true;
      }
      const subject =
        typeof decoded?.userId === 'string' ? decoded.userId.trim() : '';
      if (!subject) {
        return true;
      }
      // #4430 item 2: pass the token's version so a newer token reads the
      // account again instead of ranking as a guest for up to a minute.
      const claimedVersion = readSessionVersion(decoded.session_version);
      const currentVersion = await this.firebaseAuthGuard.liveSessionVersion(
        subject,
        claimedVersion,
      );
      if (currentVersion === null || claimedVersion !== currentVersion) {
        return true;
      }
      request['user'] = { ...decoded, sub: subject, userId: subject };
      return true;
    } catch {
      // Backend-JWT-only: do not invoke FirebaseAuthGuard / JWKS for garbage.
      return true;
    }
  }
}
