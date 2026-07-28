import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { FirebaseAuthGuard } from './firebase-auth.guard';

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
    /** Kept for composition / module wiring; intentionally unused on the hardened path. */
    private readonly _firebaseAuthGuard: FirebaseAuthGuard,
    private readonly jwtService: JwtService,
  ) {
    void this._firebaseAuthGuard;
  }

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
      if (decoded?.typ === 'refresh') {
        return true;
      }
      request['user'] = { ...decoded, sub: decoded.userId };
      return true;
    } catch {
      // Backend-JWT-only: do not invoke FirebaseAuthGuard / JWKS for garbage.
      return true;
    }
  }
}
