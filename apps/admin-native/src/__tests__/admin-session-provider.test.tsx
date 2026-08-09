// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@admin/api/sharedClient", () => ({
  getSharedAdminApiClient: async () => ({ request: vi.fn() }),
}));

import {
  AdminSessionProvider,
  useSharedAdminSession,
} from "@admin/auth/AdminSessionProvider";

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
      <AdminSessionProvider>
        <A />
        <B />
      </AdminSessionProvider>,
    );
    expect(a).toBe(b);
  });

  it("shows one status to consumers in different subtrees", () => {
    render(
      <AdminSessionProvider>
        <div>
          <Consumer label="gate" />
        </div>
        <div>
          <Consumer label="screen" />
        </div>
      </AdminSessionProvider>,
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
    expect(() => render(<Consumer label="orphan" />)).toThrow(
      /must be used inside/i,
    );
    quiet.mockRestore();
  });
});
