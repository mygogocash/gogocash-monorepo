// @vitest-environment happy-dom
/**
 * The signed-in admin as a problem report may say it (#5710 E3), shared by
 * "Report this problem" and the WebMCP tool `admin_recent_problems` (E6): the
 * role and the scope kind, plus the admin's own name, email and id, which the
 * redaction removes wherever they appear. Read without `useSession`, which
 * throws outside a `SessionProvider`.
 */
import { renderHook } from "@testing-library/react";
import { SessionContext } from "next-auth/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { useReportAdmin } from "./useReportAdmin";

function sessionOf(user: Record<string, unknown> | null) {
  const value = {
    data: user ? { expires: "2099-01-01T00:00:00.000Z", user } : null,
    status: user ? ("authenticated" as const) : ("unauthenticated" as const),
    update: async () => null,
  };
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SessionContext.Provider value={value as never}>
        {children}
      </SessionContext.Provider>
    );
  };
}

describe("useReportAdmin", () => {
  it("reads the API role, the scope kind and the admin's own values from the session", () => {
    const { result } = renderHook(() => useReportAdmin(), {
      wrapper: sessionOf({
        id: "665f0c0ffee0000000000c01",
        name: "Pim Srisuk",
        email: "pim@gogocash.co",
        apiRole: "superadmin",
        role: "super_admin",
        scope: { kind: "country", countryCodes: ["TH"] },
      }),
    });

    expect(result.current).toEqual({
      role: "superadmin",
      scopeKind: "country",
      ownValues: ["Pim Srisuk", "pim@gogocash.co", "665f0c0ffee0000000000c01"],
    });
  });

  it("falls back to the role id when the session carries no API role", () => {
    const { result } = renderHook(() => useReportAdmin(), {
      wrapper: sessionOf({
        id: "665f0c0ffee0000000000c01",
        name: "Pim Srisuk",
        email: "pim@gogocash.co",
        role: "marketing_ops",
        scope: { kind: "hq" },
      }),
    });

    expect(result.current.role).toBe("marketing_ops");
    expect(result.current.scopeKind).toBe("hq");
  });

  it("says nothing is known with no session, and with no provider at all", () => {
    const unknown = { role: null, scopeKind: null, ownValues: [] };

    const signedOut = renderHook(() => useReportAdmin(), {
      wrapper: sessionOf(null),
    });
    const noProvider = renderHook(() => useReportAdmin());

    expect(signedOut.result.current).toEqual(unknown);
    expect(noProvider.result.current).toEqual(unknown);
  });
});
