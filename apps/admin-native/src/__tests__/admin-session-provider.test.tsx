// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const logout = vi.fn(async () => {});
vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request: vi.fn(), logout }),
}));

import {
  AdminSessionProvider,
  useSharedAdminSession,
} from "@admin/auth/AdminSessionProvider";
import { sharedAdminIdentityUpdates } from "@admin/auth/adminIdentityUpdates";

function withQuery(ui: React.ReactNode, client = new QueryClient()) {
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

function Consumer({ label }: { label: string }) {
  const { state } = useSharedAdminSession();
  return (
    <span>
      {label}:{state.status}
    </span>
  );
}

describe("AdminSessionProvider", () => {
  it("gives every consumer the SAME session object", () => {
    // useAdminSession holds state in useState, so each call site had its own
    // copy. sign-in.tsx signed in and updated ITS instance while the route gate
    // held a different one that still said signed-out — the operator signed in
    // successfully and kept getting redirected back.
    let a: unknown;
    let b: unknown;
    function A() {
      a = useSharedAdminSession();
      return null;
    }
    function B() {
      b = useSharedAdminSession();
      return null;
    }
    render(
      withQuery(
        <AdminSessionProvider>
          <A />
          <B />
        </AdminSessionProvider>,
      ),
    );
    expect(a).toBe(b);
  });

  it("shows one status to consumers in different subtrees", () => {
    render(
      withQuery(
        <AdminSessionProvider>
          <div>
            <Consumer label="gate" />
          </div>
          <div>
            <Consumer label="screen" />
          </div>
        </AdminSessionProvider>,
      ),
    );
    const [gate, screenText] = screen
      .getAllByText(/:(loading|signed-out|signed-in)/)
      .map((n) => n.textContent?.split(":")[1]);
    expect(gate).toBe(screenText);
  });

  it("THROWS outside the provider rather than making a second session", () => {
    // A silent fallback would reintroduce the split-state bug invisibly: the
    // screen would work and only the gate would disagree.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(withQuery(<Consumer label="orphan" />))).toThrow(
      /must be used inside/i,
    );
    quiet.mockRestore();
  });

  it("CLEARS the query cache on sign out", async () => {
    // Clearing the store stops new requests succeeding; cached entries still
    // render straight from memory. On a shared ops device the next operator
    // would open the dashboard and see the previous operator's figures.
    const client = new QueryClient();
    client.setQueryData(["admin", "dashboard"], { revenue: 42 });

    let signOut!: () => Promise<void>;
    function Grab() {
      signOut = useSharedAdminSession().signOut;
      return null;
    }
    render(
      withQuery(
        <AdminSessionProvider>
          <Grab />
        </AdminSessionProvider>,
        client,
      ),
    );

    expect(client.getQueryData(["admin", "dashboard"])).toEqual({
      revenue: 42,
    });
    await act(async () => {
      await signOut();
    });
    expect(client.getQueryData(["admin", "dashboard"])).toBeUndefined();
  });

  it("clears the cache even when logout THROWS", async () => {
    // The clear lives in a `finally` on purpose: a sign-out that failed partway
    // is exactly when stale figures must not stay on screen.
    logout.mockRejectedValueOnce(new Error("store unavailable"));
    const client = new QueryClient();
    client.setQueryData(["admin", "dashboard"], { revenue: 42 });

    let signOut!: () => Promise<void>;
    function Grab() {
      signOut = useSharedAdminSession().signOut;
      return null;
    }
    render(
      withQuery(
        <AdminSessionProvider>
          <Grab />
        </AdminSessionProvider>,
        client,
      ),
    );

    await act(async () => {
      await signOut().catch(() => {});
    });
    expect(client.getQueryData(["admin", "dashboard"])).toBeUndefined();
  });

  it("clears cached admin data when refresh invalidation signs out automatically", async () => {
    const client = new QueryClient();
    render(
      withQuery(
        <AdminSessionProvider>
          <Consumer label="gate" />
        </AdminSessionProvider>,
        client,
      ),
    );

    act(() => {
      sharedAdminIdentityUpdates.publish({
        _id: "admin-a",
        role: "superadmin",
        writesEnabled: false,
      });
    });
    await waitFor(() =>
      expect(screen.getByText("gate:signed-in")).toBeTruthy(),
    );
    client.setQueryData(["dashboard", "stats"], { revenue: 42 });

    act(() => sharedAdminIdentityUpdates.publish(null));

    await waitFor(() =>
      expect(client.getQueryData(["dashboard", "stats"])).toBeUndefined(),
    );
  });

  it("clears cached admin data when a different admin signs in", async () => {
    const client = new QueryClient();
    render(
      withQuery(
        <AdminSessionProvider>
          <Consumer label="gate" />
        </AdminSessionProvider>,
        client,
      ),
    );

    act(() => {
      sharedAdminIdentityUpdates.publish({
        _id: "admin-a",
        role: "superadmin",
        writesEnabled: false,
      });
    });
    await waitFor(() =>
      expect(screen.getByText("gate:signed-in")).toBeTruthy(),
    );
    client.setQueryData(["partners", "list"], [{ id: "secret-from-a" }]);

    act(() => {
      sharedAdminIdentityUpdates.publish({
        _id: "admin-b",
        role: "viewer",
        writesEnabled: false,
      });
    });

    await waitFor(() =>
      expect(client.getQueryData(["partners", "list"])).toBeUndefined(),
    );
  });
});
