// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RememberLastPage from "./RememberLastPage";

vi.mock("next/navigation", () => ({
  usePathname: () => "/withdraw/u1",
  useSearchParams: () => new URLSearchParams("section=withdrawals"),
}));

afterEach(() => {
  cleanup();
  document.cookie = "ggc_admin_last_page=; path=/; max-age=0";
  vi.unstubAllEnvs();
});

describe("RememberLastPage", () => {
  it("on the local preview > saves the page you are on (owner, 25 Oct 2026)", () => {
    vi.stubEnv("NODE_ENV", "development");
    render(<RememberLastPage />);
    expect(document.cookie).toContain(
      "ggc_admin_last_page=%2Fwithdraw%2Fu1%3Fsection%3Dwithdrawals",
    );
  });

  it("on the live admin > saves nothing", () => {
    vi.stubEnv("NODE_ENV", "production");
    render(<RememberLastPage />);
    expect(document.cookie).not.toContain("%2Fwithdraw");
  });

  it("is mounted once for every admin page, in the old frame and the new", () => {
    const layout = readFileSync(
      resolve(process.cwd(), "src/app/(admin)/layout.tsx"),
      "utf8",
    );
    const mount = layout.indexOf("<RememberLastPage />");
    expect(layout.split("<RememberLastPage />")).toHaveLength(2);
    // In AdminLayout itself, before it picks a frame.
    expect(mount).toBeGreaterThan(
      layout.indexOf("export default function AdminLayout"),
    );
    expect(mount).toBeLessThan(layout.indexOf("function AdminFrameLayout"));
  });
});
