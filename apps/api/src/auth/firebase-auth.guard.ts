// src/auth/firebase-auth.guard.ts
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from 'src/user/schemas/user.schema';
import { verifyFirebaseIdTokenWithProject } from './firebase-admin.provider';
import {
  isLinkableSecondaryLogin,
  secondaryLoginLogLine,
  secondaryLoginRefused,
} from './firebase-secondary-login';
import { firebaseLoginPredatesRevocation } from './firebase-session-revocation';
import {
  followMergedAccount,
  readMergedPointer,
} from 'src/user/merged-account';
import { firebaseSocialIdentityField } from './social-link-policy';
import { forwardedLoginRefusal } from './forwarded-login';
import { passwordSignInRetired } from './retired-password-login';
import {
  phoneSignInNumberReplaced,
  phoneSignUpLoginWithOtherProvider,
} from './replaced-phone-login';

type CachedDecode = { sub: string; firebaseId: string; expiresAt: number };

const FIREBASE_TOKEN_CACHE = new Map<string, CachedDecode>();
const FIREBASE_TOKEN_CACHE_TTL_MS = 60 * 1000;
const FIREBASE_TOKEN_CACHE_MAX = 5000;

const cacheGet = (key: string): CachedDecode | null => {
  const hit = FIREBASE_TOKEN_CACHE.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    FIREBASE_TOKEN_CACHE.delete(key);
    return null;
  }
  return hit;
};

const cacheSet = (key: string, value: CachedDecode): void => {
  if (FIREBASE_TOKEN_CACHE.size >= FIREBASE_TOKEN_CACHE_MAX) {
    const firstKey = FIREBASE_TOKEN_CACHE.keys().next().value;
    if (firstKey) FIREBASE_TOKEN_CACHE.delete(firstKey);
  }
  FIREBASE_TOKEN_CACHE.set(key, value);
};

/*
 * #1880 — customer session revocation.
 *
 * Path 1 below used to set `request['user']` straight from the claims and
 * return, with no database read at all. That is why "sign out everywhere" was
 * unimplementable, and why even `disabled: true` left already-issued access
 * tokens working until they expired — up to 24 hours.
 *
 * The version is therefore checked on EVERY authenticated request. Keyed by
 * SUBJECT, not by token: keying on the token would let a revoked session keep
 * riding its own cached entry, because the entry needing invalidation is the
 * one it refreshes. Cache TTL is the revocation latency — 60s here, matching
 * the founder's "within a minute" call on #1880.
 */
type CachedSessionVersion = { expiresAt: number; version: number | null };

const SESSION_VERSION_CACHE = new Map<string, CachedSessionVersion>();
const SESSION_VERSION_CACHE_TTL_MS = 60 * 1000;
const SESSION_VERSION_CACHE_MAX = 5000;

/** Test seam. The cache is module-level, so specs would otherwise bleed. */
export const resetSessionVersionCacheForTests = (): void => {
  SESSION_VERSION_CACHE.clear();
};

/**
 * A token minted before this field existed carries no `session_version`, and a
 * user row predating it has none either. Both read as 0, so deploying this does
 * not sign anyone out — only an actual revocation moves the number.
 */
export const readSessionVersion = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;

@Injectable()
export class FirebaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(FirebaseAuthGuard.name);

  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    private jwtService: JwtService,
  ) {}

  /**
   * Current `session_version` for a subject, or null when it cannot be
   * established — account missing, or the read failed.
   *
   * Cached for 60s, which IS the revocation window: a bump takes effect once
   * every cached entry has aged out. Callers treat null as a refusal rather
   * than as "unknown, carry on", so a database outage cannot quietly disable
   * revocation for everyone.
   */
  /**
   * Optional-auth routes reuse this so revoked tokens fall through to guest.
   *
   * #4430 item 2: `claimed` is the token's own session_version. A token NEWER
   * than the cached version was minted after a bump this process has not seen
   * (an email change hands the device that made it a fresh pair), so the
   * cached entry is stale and is read once more. Versions only grow and the
   * token is signed, so a newer claim cannot be forged; an older token still
   * waits out the cache TTL, as before.
   */
  async liveSessionVersion(
    subject: string,
    claimed?: number,
  ): Promise<number | null> {
    const cached = await this.resolveSessionVersion(subject);
    if (cached === null || claimed === undefined || claimed <= cached) {
      return cached;
    }
    SESSION_VERSION_CACHE.delete(subject);
    return this.resolveSessionVersion(subject);
  }

  private async resolveSessionVersion(subject: string): Promise<number | null> {
    const cached = SESSION_VERSION_CACHE.get(subject);
    if (cached && cached.expiresAt >= Date.now()) {
      return cached.version;
    }
    SESSION_VERSION_CACHE.delete(subject);

    let version: number | null = null;
    try {
      const stored = (await this.userModel
        .findOne(
          { _id: subject },
          { disabled: 1, session_version: 1, merged_into_user_id: 1 },
        )
        .lean()
        .exec()) as {
        disabled?: unknown;
        session_version?: unknown;
        merged_into_user_id?: unknown;
      } | null;
      // A disabled account is refused on the same read. `disabled` used to be
      // checked only at refresh, so disabling an account left its live access
      // tokens working for up to 24 hours; null here means "refuse", which is
      // exactly the treatment a missing account already gets.
      // #4336 slice C: so is a closed (merged) account, whatever its pointer
      // holds. Its money moved to the kept account, and every sign-in opens
      // that one, so no session may act on the closed one even if a path
      // ever minted it one.
      version =
        stored &&
        stored.disabled !== true &&
        readMergedPointer(stored.merged_into_user_id).state === 'none'
          ? readSessionVersion(stored.session_version)
          : null;
    } catch (error) {
      // Do NOT cache a failed read — a transient outage must not pin every
      // session shut for the full TTL. Refuse this request and retry the next.
      this.logger.error(
        `session_version lookup failed for ${subject}: ${String(error)}`,
      );
      return null;
    }

    if (SESSION_VERSION_CACHE.size >= SESSION_VERSION_CACHE_MAX) {
      const firstKey = SESSION_VERSION_CACHE.keys().next().value;
      if (firstKey) SESSION_VERSION_CACHE.delete(firstKey);
    }
    SESSION_VERSION_CACHE.set(subject, {
      expiresAt: Date.now() + SESSION_VERSION_CACHE_TTL_MS,
      version,
    });
    return version;
  }

  /**
   * #4336 slice C: the account a Firebase login acts as. Its own account when
   * that was never merged (no read); otherwise the end of the merge chain.
   * Throws (and the caller refuses) when the chain cannot be followed, or the
   * kept account is disabled or signed out everywhere after this login, or
   * the login fails the kept account's own #2816 or #3664 check (review round
   * 1 F1, founder answer 1 A of 1 Nov 2026; see forwarded-login.ts).
   */
  private async forwardMergedLogin(
    user: { _id: unknown; merged_into_user_id?: unknown },
    decoded: {
      uid?: unknown;
      auth_time?: unknown;
      phone_number?: unknown;
      firebase?: { sign_in_provider?: unknown };
    },
  ): Promise<string> {
    if (readMergedPointer(user.merged_into_user_id).state === 'none') {
      return String(user._id);
    }
    const { account: kept } = await followMergedAccount<{
      _id: unknown;
      merged_into_user_id?: unknown;
      disabled?: unknown;
      anonymized_at?: unknown;
      sessions_revoked_at?: unknown;
      verified_phone_e164?: unknown;
      id_firebase?: unknown;
      id_password?: unknown;
      id_google?: unknown;
      id_facebook?: unknown;
      provider?: unknown;
      retired_password_uids?: unknown;
    }>(user, async (id) =>
      this.userModel
        .findOne(
          { _id: id },
          {
            _id: 1,
            merged_into_user_id: 1,
            disabled: 1,
            anonymized_at: 1,
            sessions_revoked_at: 1,
            verified_phone_e164: 1,
            id_firebase: 1,
            id_password: 1,
            id_google: 1,
            id_facebook: 1,
            provider: 1,
            retired_password_uids: 1,
          },
        )
        .lean(),
    );
    if (
      forwardedLoginRefusal(kept, {
        uid: decoded.uid,
        provider: decoded.firebase?.sign_in_provider,
        phoneNumber: decoded.phone_number,
      })
    ) {
      throw new UnauthorizedException('Login is not one of the kept account');
    }
    if (kept.disabled === true || kept.anonymized_at) {
      throw new UnauthorizedException('Account is disabled');
    }
    if (
      firebaseLoginPredatesRevocation(
        decoded.auth_time,
        kept.sessions_revoked_at,
      )
    ) {
      throw new UnauthorizedException('Firebase login predates sign out');
    }
    return String(kept._id);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const [type, token] = request.headers.authorization?.split(' ') ?? [];

    if (type !== 'Bearer' || !token) {
      throw new UnauthorizedException('Missing token');
    }

    // Path 1: backend-issued JWT (existing behaviour, fast path).
    //
    // Verification and authorization are deliberately separated. They used to
    // share one `try`, so a rejection thrown inside it was swallowed by the
    // `catch` and only became a 401 because the Firebase path happened to fail
    // too — the right status for the wrong reason. A credential that verifies
    // but is not an access token is now refused outright.
    let backendClaims: Record<string, unknown> | null = null;
    try {
      backendClaims = this.jwtService.verify(token, {
        secret: process.env.JWT_SECRET,
      });
    } catch {
      // Not a backend JWT — fall through to Firebase ID token verification.
      backendClaims = null;
    }

    if (backendClaims) {
      // Every credential minted with JWT_SECRET that is NOT an access token
      // carries a `typ`; access tokens (`generateToken`) carry none. Requiring
      // its ABSENCE, rather than denying `typ === 'refresh'` by name, is what
      // stops the next token kind from silently authorizing API calls — the
      // OTP temp token slipped through precisely because it marked itself with
      // `type` rather than `typ` and the denylist could not see it.
      if (backendClaims.typ !== undefined && backendClaims.typ !== null) {
        throw new UnauthorizedException(
          'Your session has expired. Please sign in again.',
        );
      }

      // `sub` used to be assigned unconditionally from `userId`, and the guard
      // returned true regardless. `AuthService.generateTempToken` signs
      // `{ email, type: 'otp_verified' }` with this same secret and is handed
      // to the client, so that token authenticated a request as
      // `sub: undefined` — an authenticated principal with no user behind it.
      // Endpoints that treat `sub` as optional would then act on it.
      const subject =
        typeof backendClaims.userId === 'string'
          ? backendClaims.userId.trim()
          : '';
      if (!subject) {
        throw new UnauthorizedException(
          'Your session has expired. Please sign in again.',
        );
      }

      // #1880. The one authoritative read on this path. Without it the claims
      // are self-certifying and nothing can revoke them. #4430 item 2: a token
      // newer than the cache reads the account again (liveSessionVersion).
      const claimedVersion = readSessionVersion(backendClaims.session_version);
      const currentVersion = await this.liveSessionVersion(
        subject,
        claimedVersion,
      );
      if (currentVersion === null) {
        // The account is gone, or the lookup failed. Fail closed: serving the
        // request would silently skip a security control.
        throw new UnauthorizedException(
          'Your session has expired. Please sign in again.',
        );
      }
      if (claimedVersion !== currentVersion) {
        throw new UnauthorizedException(
          'Your session has expired. Please sign in again.',
        );
      }

      request['user'] = { ...backendClaims, sub: subject, userId: subject };
      return true;
    }

    // Path 2: Firebase ID token. Auto-refreshed by Firebase SDK on the client,
    // so users no longer need to re-login when our backend JWT expires.
    try {
      const cached = cacheGet(token);
      if (cached) {
        request['user'] = {
          sub: cached.sub,
          userId: cached.sub,
          firebaseId: cached.firebaseId,
        };
        return true;
      }

      const { decoded, project } =
        await verifyFirebaseIdTokenWithProject(token);
      const viaSecondary = project === 'secondary';
      // The staging project is a secondary login only, and it matches by uid
      // alone. A uid not shaped like a real Firebase uid is refused before any
      // lookup (security decision 15).
      if (viaSecondary && !isLinkableSecondaryLogin(decoded)) {
        this.logger.warn(
          secondaryLoginLogLine({
            path: 'guard',
            outcome: 'refused',
            reason: 'unlinkable_uid',
            provider: decoded.firebase?.sign_in_provider,
          }),
        );
        throw secondaryLoginRefused();
      }
      // Email fallback only when BOTH sides proved the address. The token
      // must carry `email_verified`, so an unverified token holding someone
      // else's address never resolves to that victim's account. The stored row
      // must carry it too (SEC-4): an account registered through an unverified
      // Firebase password sign-up holds an address nobody proved, and the real
      // owner's verified token must not land in it.
      const emailFallback =
        !viaSecondary && decoded.email && decoded.email_verified === true
          ? [{ email: decoded.email, email_verified: true }]
          : [];
      // A Google/Facebook identity linked from Profile is stored in its own
      // field (`id_firebase` is single-valued), so without this the member could
      // complete that sign-in and then get 401 on every authenticated request —
      // the token's uid matches no `id_firebase`. Mirrors signInFirebase.
      const linkedSocialField = firebaseSocialIdentityField(
        decoded.firebase?.sign_in_provider,
      );
      const linkedSocialFallback = linkedSocialField
        ? [{ [linkedSocialField]: decoded.uid }]
        : [];
      const projection = {
        _id: 1,
        id_firebase: 1,
        id_google: 1,
        id_facebook: 1,
        id_password: 1,
        retired_password_uids: 1,
        disabled: 1,
        sessions_revoked_at: 1,
        verified_phone_e164: 1,
        provider: 1,
        merged_into_user_id: 1,
      };
      // #4336 review round 3 (R3-1): the token's own uid first (its main or
      // linked login). The verified-email fallback is asked only when no row
      // holds the uid, so one `$or` can never answer an email row while
      // another row holds the token's own login.
      let user = await this.userModel
        .findOne(
          { $or: [{ id_firebase: decoded.uid }, ...linkedSocialFallback] },
          projection,
        )
        .lean();
      let foundByEmail = false;
      if (!user && emailFallback.length > 0) {
        user = await this.userModel
          .findOne(emailFallback[0], projection)
          .lean();
        foundByEmail = Boolean(user);
      }

      if (!user) {
        if (viaSecondary) {
          this.logger.warn(
            secondaryLoginLogLine({
              path: 'guard',
              outcome: 'refused',
              reason: 'unlinked',
              provider: decoded.firebase?.sign_in_provider,
            }),
          );
        }
        throw new UnauthorizedException('User not found');
      }
      // #4336 review round 3 (R3-1): an account merged into another one and
      // found ONLY by its verified email is refused, never forwarded. The
      // token's uid is none of its logins; it proves the closed account's
      // inbox, which is no way into the kept account (founder answer 1 A; the
      // same rule as LINE by email, round 2 R2-1). Read raw (`lean`), so a
      // broken pointer refuses too. Found by its own uid, it still forwards.
      if (
        foundByEmail &&
        readMergedPointer(
          (user as { merged_into_user_id?: unknown }).merged_into_user_id,
        ).state !== 'none'
      ) {
        throw new UnauthorizedException('Merged account found by email');
      }
      // Same account-state rule as Path 1 (`resolveSessionVersion`): a disabled
      // account is refused. Erasure sets `disabled` in the same write as
      // `anonymized_at`, so this covers anonymised accounts too. Read on the
      // identity lookup itself, so it costs no extra query; the catch below
      // turns it into the generic session copy.
      if ((user as { disabled?: unknown }).disabled === true) {
        throw new UnauthorizedException('Account is disabled');
      }
      // SEC-7: Path 1's session_version check, for a token that has no
      // version. Same lookup, so no extra query; a cached token keeps working
      // for at most the 60s cache TTL, the same window Path 1 has.
      if (
        firebaseLoginPredatesRevocation(
          decoded.auth_time,
          (user as { sessions_revoked_at?: unknown }).sessions_revoked_at,
        )
      ) {
        throw new UnauthorizedException('Firebase login predates sign out');
      }
      // #3664: an email change retires the old address's password login when
      // the same uid is still the account's main or a linked social login.
      // Its password sign-ins no longer reach the account. Any other provider
      // on the same uid is unaffected.
      if (
        passwordSignInRetired(
          user,
          decoded.uid,
          decoded.firebase?.sign_in_provider,
        )
      ) {
        throw new UnauthorizedException('Retired password login');
      }
      // #2816: a phone login the account moved off does not reach it (see
      // signInFirebase). Other providers on the same uid are unaffected.
      if (
        phoneSignInNumberReplaced(
          user,
          decoded.firebase?.sign_in_provider,
          decoded.phone_number,
        )
      ) {
        throw new UnauthorizedException('Replaced phone login');
      }
      // #2816: a phone sign-up's own login reaches it only through a phone
      // sign-in (see signInFirebase). Logins linked from Profile have their
      // own uids and are unaffected.
      if (
        phoneSignUpLoginWithOtherProvider(
          user,
          decoded.uid,
          decoded.firebase?.sign_in_provider,
        )
      ) {
        throw new UnauthorizedException('Phone sign-up login used another way');
      }
      // On a linked-social match the stored uid SHOULD differ — that is the
      // whole point of the extra field — so only the email-fallback case is
      // worth a warning.
      const matchedLinkedSocial = Boolean(
        linkedSocialField &&
        (user as unknown as Record<string, unknown>)[linkedSocialField] ===
          decoded.uid,
      );
      if (
        !matchedLinkedSocial &&
        user.id_firebase &&
        user.id_firebase !== decoded.uid
      ) {
        this.logger.warn(
          `Firebase uid mismatch on email-fallback login: token uid ${decoded.uid} resolved user ${String(user._id)} (stored uid differs)`,
        );
      }

      if (viaSecondary) {
        this.logger.warn(
          secondaryLoginLogLine({
            path: 'guard',
            outcome: 'allowed',
            provider: decoded.firebase?.sign_in_provider,
            userId: user._id,
          }),
        );
      }

      // #4336 slice C: a login of an account merged into another one acts as
      // the kept account (AC 12), after every refusal above that belongs to
      // this login. The kept account's own state is checked on its row:
      // disabled or erased, and SEC-7 against its sign-out-everywhere time. A
      // pointer that cannot be followed throws, and the catch below refuses.
      const sub = await this.forwardMergedLogin(user, decoded);
      cacheSet(token, {
        sub,
        firebaseId: decoded.uid,
        expiresAt: Date.now() + FIREBASE_TOKEN_CACHE_TTL_MS,
      });

      request['user'] = { sub, userId: sub, firebaseId: decoded.uid };
      return true;
    } catch (errorData: any) {
      // Keep the raw upstream reason in server logs; clients get generic copy.
      this.logger.warn(
        `Firebase token verification failed: ${errorData?.message ?? 'unknown error'}`,
      );
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }
  }
}
