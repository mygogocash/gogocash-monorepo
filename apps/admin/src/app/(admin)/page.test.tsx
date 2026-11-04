// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminRootPage from "./page";

const h = vi.hoisted(() => ({
  saved: undefined as string | undefined,
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "ggc_admin_last_page" && h.saved !== undefined
        ? { name, value: h.saved }
        : undefined,
  }),
}));

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  h.saved = undefined;
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("the admin front door", () => {
  it("on the local preview > reopens the last page (owner, 25 Oct 2026)", async () => {
    vi.stubEnv("NODE_ENV", "development");
    h.saved = "/withdraw/u1?section=withdrawals";
    await expect(AdminRootPage(props)).rejects.toThrow(
      "redirect:/withdraw/u1?section=withdrawals",
    );
  });

  it("on the local preview with nothing saved > Platform dashboard", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await expect(AdminRootPage(props)).rejects.toThrow("redirect:/dashboard");
  });

  it("on the live admin > Platform dashboard, whatever was saved", async () => {
    vi.stubEnv("NODE_ENV", "production");
    h.saved = "/withdraw/u1?section=withdrawals";
    await expect(AdminRootPage(props)).rejects.toThrow("redirect:/dashboard");
  });
});
