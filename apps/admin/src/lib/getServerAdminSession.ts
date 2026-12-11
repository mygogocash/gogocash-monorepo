import { headers } from "next/headers";
import { getServerSession } from "next-auth/next";
import type { Session } from "next-auth";
import { authOptions } from "@/lib/authOptions";
import { verifyAccessGate } from "@/lib/cloudflareAccess";

/**
 * Reads the signed-in admin session on the server during SSR so
 * `<SessionProvider session={initialSession}>` hydrates immediately without a
 * client-side `/api/auth/session` round-trip waterfall on first paint.
 *
 * Returns:
 * - `Session`: verified server session matching the current Cloudflare Access
 *   human identity (when Access is enforced).
 * - `null`: confirmed unauthenticated request, denied Access gate, or a stale
 *   NextAuth cookie whose email does not match the current verified Cloudflare
 *   Access human operator (mirrors `proxy.ts` PR #8841 so public routes never
 *   serialize a prior operator's session into SSR HTML / RSC payloads).
 * - `undefined`: static export (`BUILD_FOR_FIREBASE === "1"`) or SSR read error
 *   so `<SessionProvider>` keeps its client `/api/auth/session` fallback instead
 *   of locking out a signed-in user or breaking static-export shims.
 */
export async function getServerAdminSession(): Promise<
  Session | null | undefined
> {
  if (process.env.BUILD_FOR_FIREBASE === "1") {
    return undefined;
  }
  try {
    const reqHeaders = await headers();
    const gate = await verifyAccessGate({ headers: reqHeaders });
    if (gate.denial) {
      return null;
    }
    const session = await getServerSession(authOptions);
    if (!session) {
      return null;
    }
    if (gate.mode === "enforce" && gate.isHuman && gate.email) {
      const sessionEmail =
        typeof session.user?.email === "string"
          ? session.user.email.trim().toLowerCase()
          : null;
      if (!sessionEmail || sessionEmail !== gate.email) {
        return null;
      }
    }
    return session;
  } catch {
    return undefined;
  }
}
