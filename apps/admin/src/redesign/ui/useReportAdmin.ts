"use client";

import { SessionContext } from "next-auth/react";
import { useContext } from "react";

import { resolveAccessFromSession } from "@/lib/rbac/geoScope";

import type { ReportAdmin } from "./problemReport";

/**
 * The signed-in admin, as far as a problem report may say it (#5710 E3): the
 * role and the scope kind, plus the admin's own name, email and id, which the
 * redaction removes wherever they appear. Shared by "Report this problem" and
 * the WebMCP tool `admin_recent_problems` (E6), so the two say the same about
 * the admin.
 *
 * Read from the session context without `useSession`, which throws outside a
 * `SessionProvider` (a kit test, a guide card): no session reads as not known.
 */
export function useReportAdmin(): ReportAdmin {
  const session = useContext(SessionContext);
  const user = session?.data?.user;
  if (!user) return { role: null, scopeKind: null, ownValues: [] };
  return {
    role: user.apiRole ?? user.role ?? null,
    scopeKind: resolveAccessFromSession(user).scope.kind,
    ownValues: [user.name, user.email, user.id],
  };
}
