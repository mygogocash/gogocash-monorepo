import { getServerSession } from "next-auth/next";
import type { Session } from "next-auth";
import { authOptions } from "@/lib/authOptions";

/**
 * Reads the signed-in admin session on the server during SSR so
 * `<SessionProvider session={initialSession}>` hydrates immediately without a
 * client-side `/api/auth/session` round-trip waterfall on first paint.
 *
 * Returns `null` during static export (`BUILD_FOR_FIREBASE === "1"`) or when
 * called outside a dynamic request context (e.g. build-time prerender).
 */
export async function getServerAdminSession(): Promise<Session | null> {
  if (process.env.BUILD_FOR_FIREBASE === "1") {
    return null;
  }
  try {
    return await getServerSession(authOptions);
  } catch {
    return null;
  }
}
