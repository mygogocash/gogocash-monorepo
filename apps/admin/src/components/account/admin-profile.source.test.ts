import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

describe("admin profile is the signed-in operator, not TailAdmin mock", () => {
  it("profile page > given metadata > then it is GoGoCash Admin, not TailAdmin", () => {
    const page = read("app/(admin)/(others-pages)/profile/page.tsx");
    expect(page).toContain('title: "Profile | GoGoCash Admin"');
    expect(page).not.toMatch(/TailAdmin/);
    expect(page).not.toMatch(/Musharof/);
    expect(page).toContain("AdminIdentityCard");
  });

  it("account settings > given the header menu > then it has its own route", () => {
    const dropdown = read("components/header/UserDropdown.tsx");
    expect(dropdown).toContain('href="/account-settings"');
    expect(
      read("app/(admin)/(others-pages)/account-settings/page.tsx"),
    ).toContain("AdminAccountSettingsForm");
  });

  it("api client > given profile > then it talks to /admin/profile, not customer /user/profile", () => {
    const api = read("lib/api/client/auth.ts");
    expect(api).toMatch(/getProfile[\s\S]*?\/admin\/profile/);
    expect(api).toMatch(/updateProfile[\s\S]*?\/admin\/profile/);
    expect(api).toMatch(/changePassword[\s\S]*?\/admin\/change-password/);
    expect(api).not.toMatch(/\/user\/change-password/);
  });
});
