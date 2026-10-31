"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";

import { useRolesQuery } from "@/hooks/useRoles";
import { usePermissions } from "@/hooks/usePermissions";
import { fromApiRole, isRole, ROLE_LABELS } from "@/lib/rbac";
import type { RoleDef } from "@/types/api";

import { FRAME_SECTIONS, resolveFrameLocation } from "../frame/frameNav";
import ErrorState from "./ErrorState";

/**
 * The blocked page's name in the menu. The guards send its path as `from`
 * (`proxy.ts`, `RoutePermissionGuard`), but anyone can write a link with any
 * `from`, so only a name from the admin menu is ever shown, never what was
 * sent. The whole menu is searched: the admin's own menu leaves out the very
 * pages their role cannot open.
 */
function blockedPageName(from: string | null): string | null {
  if (!from?.startsWith("/")) return null;
  return resolveFrameLocation(FRAME_SECTIONS, from, "")?.item.label ?? null;
}

/** A built-in role by its label; a custom role by its name in the role list. */
function roleName(role: string, roles: readonly RoleDef[] | undefined): string {
  const builtIn = fromApiRole(role);
  if (isRole(builtIn)) return ROLE_LABELS[builtIn];
  return roles?.find((def) => def.id === role)?.label ?? role;
}

function AccessDenied({ from }: { from: string | null }) {
  const { role } = usePermissions();
  const { data } = useRolesQuery();
  const page = blockedPageName(from) ?? "this page";
  return (
    <ErrorState
      icon="lock"
      title="Access denied"
      lines={[
        `Your role, ${roleName(role, data?.data)}, cannot open ${page}.`,
        // adminUsers:manage, which changes an admin's role, is the Super
        // Admin's alone among the built-in roles (pinned by the page's test).
        "A Super Admin can change your role.",
      ]}
    />
  );
}

function AccessDeniedFromAddress() {
  const from = useSearchParams().get("from");
  return <AccessDenied from={from} />;
}

/**
 * Page 82, board 1A · Access denied (#4334): the page that was blocked, the
 * admin's role, and who can change it. It opens inside the admin, where the
 * frame shows the rail only, as for every page outside the menu (#4354).
 */
export default function AccessDeniedPage() {
  // The address is read behind Suspense, as the frame reads it, so the page
  // never waits on it; until then it says "this page".
  return (
    <Suspense fallback={<AccessDenied from={null} />}>
      <AccessDeniedFromAddress />
    </Suspense>
  );
}
