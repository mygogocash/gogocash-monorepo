/**
 * The one secret both halves of the session must agree on.
 *
 * `route.ts` encrypts the NextAuth session with it; `proxy.ts` decrypts with it
 * to decide whether a request is authenticated. When it was unset, the proxy
 * skipped `getToken` and treated every request as anonymous — so signing in
 * succeeded, set a real cookie, and the next navigation redirected back to
 * /signin. Nothing logged an error, so it presented as a rejected password.
 *
 * `npm run dev` in apps/admin sets no NEXTAUTH_SECRET (only e2e-stack.sh does),
 * which made a locally-run admin impossible to enter. Development therefore
 * falls back to a fixed, obviously-local value so the loop cannot happen.
 *
 * Anywhere else this still returns undefined and the proxy keeps refusing: a
 * hardcoded fallback on a deployed admin would let anyone forge a superadmin
 * session. Guessable beats locked-out only on a laptop.
 */
export const DEV_NEXTAUTH_SECRET = "gogocash-local-dev-nextauth-secret";

export type NextAuthSecretEnv = {
  NEXTAUTH_SECRET?: string;
  NODE_ENV?: string;
};

export function resolveNextAuthSecret(
  env: NextAuthSecretEnv = process.env,
): string | undefined {
  const configured = env.NEXTAUTH_SECRET?.trim();
  if (configured) return configured;
  return env.NODE_ENV === "development" ? DEV_NEXTAUTH_SECRET : undefined;
}
