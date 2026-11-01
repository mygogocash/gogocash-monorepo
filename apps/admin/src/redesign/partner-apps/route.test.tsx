import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PartnersPage from "@/app/(admin)/(others-pages)/partners/page";
import PartnerDetailPage from "@/app/(admin)/(others-pages)/partners/[key]/page";
import PartnersTable from "@/components/partners/PartnersTable";
import PartnerDetail from "@/components/partners/PartnerDetail";

import PartnerAppPage from "./PartnerAppPage";
import PartnerAppsPage from "./PartnerAppsPage";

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
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

const listProps = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

const detailProps = {
  params: Promise.resolve({ key: "minipay" }),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/partners: the design-mix switch (#4267)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps > then the redesigned list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,partner-apps");
    const page = await PartnersPage(listProps);
    expect(isValidElement(page) && page.type).toBe(PartnerAppsPage);
  });

  it("given the piece off > then the classic list, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,feature-status");
    const page = await PartnersPage(listProps);
    expect(isValidElement(page) && page.type).not.toBe(PartnerAppsPage);
    expect(findElement(page, PartnersTable)).not.toBeNull();
  });

  it("given all > then the redesigned list", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await PartnersPage(listProps);
    expect(isValidElement(page) && page.type).toBe(PartnerAppsPage);
  });
});

describe("/partners/[key]: the design-mix switch (#4267)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=partner-apps > then the redesigned detail", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,partner-apps");
    const page = await PartnerDetailPage(detailProps);
    expect(isValidElement(page) && page.type).toBe(PartnerAppPage);
    expect((page as ReactElement).props).toMatchObject({
      partnerKey: "minipay",
    });
  });

  it("given the piece off > then the classic detail, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await PartnerDetailPage(detailProps);
    expect(isValidElement(page) && page.type).not.toBe(PartnerAppPage);
    expect(findElement(page, PartnerDetail)).not.toBeNull();
  });
});
