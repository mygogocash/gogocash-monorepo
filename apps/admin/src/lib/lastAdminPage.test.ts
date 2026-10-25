import { describe, expect, it } from "vitest";

import {
  isLastPageResumeOn,
  lastPageCookie,
  resumeAdminPath,
} from "./lastAdminPage";

describe("resumeAdminPath (the preview reopens the last page, owner 25 Oct 2026)", () => {
  it("given a saved member page > then that page reopens", () => {
    expect(resumeAdminPath("/withdraw/u1?section=withdrawals")).toBe(
      "/withdraw/u1?section=withdrawals",
    );
  });

  it("given nothing saved > then Platform dashboard", () => {
    expect(resumeAdminPath(undefined)).toBe("/dashboard");
    expect(resumeAdminPath("")).toBe("/dashboard");
  });

  it.each([
    "//evil.example",
    "/\\evil.example",
    "https://evil.example/x",
    "dashboard",
    "/",
    "/signin",
    "/signin?callbackUrl=%2Fusers",
    "/api/mock/admin/roles",
  ])("given %s > then Platform dashboard", (saved) => {
    expect(resumeAdminPath(saved)).toBe("/dashboard");
  });
});

describe("lastPageCookie", () => {
  it("given a page > then it is saved for the whole admin for 30 days", () => {
    expect(lastPageCookie("/withdraw/u1?section=withdrawals")).toBe(
      "ggc_admin_last_page=%2Fwithdraw%2Fu1%3Fsection%3Dwithdrawals; path=/; max-age=2592000; samesite=lax",
    );
  });
});

describe("isLastPageResumeOn", () => {
  it("given the local preview > then on; given the live admin build > then off", () => {
    expect(isLastPageResumeOn({ NODE_ENV: "development" })).toBe(true);
    expect(isLastPageResumeOn({ NODE_ENV: "production" })).toBe(false);
    expect(isLastPageResumeOn({})).toBe(false);
  });
});
