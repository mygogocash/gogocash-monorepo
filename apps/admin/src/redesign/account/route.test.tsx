import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProfileRoute from "@/app/(admin)/(others-pages)/profile/page";
import AccountSettingsRoute from "@/app/(admin)/(others-pages)/account-settings/page";
import AdminIdentityCard from "@/components/account/AdminIdentityCard";
import AdminAccountSettingsForm from "@/components/account/AdminAccountSettingsForm";

import AccountSettingsPage from "./AccountSettingsPage";
import ProfilePage from "./ProfilePage";

// Walks a server page's element tree through `children` (arrays too).
function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode };
  return findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/profile: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=account > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,account");
    const page = await ProfileRoute(props);
    expect(isValidElement(page) && page.type).toBe(ProfilePage);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await ProfileRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(ProfilePage);
    expect(findElement(page, AdminIdentityCard)).not.toBeNull();
  });
});

describe("/account-settings: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=account > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,account");
    const page = await AccountSettingsRoute(props);
    expect(isValidElement(page) && page.type).toBe(AccountSettingsPage);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,errors");
    const page = await AccountSettingsRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(AccountSettingsPage);
    expect(findElement(page, AdminAccountSettingsForm)).not.toBeNull();
  });
});
