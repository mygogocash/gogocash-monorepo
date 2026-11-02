/**
 * Page 55 (#4244) behind NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `popup-status`.
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BannerPopupHistoryPage from "@/app/(admin)/(others-pages)/banner/popup-history/page";
import AppOpenPopupStatusTable from "@/components/banner/AppOpenPopupStatusTable";
import BannerInactiveSlotsSection from "@/components/banner/BannerInactiveSlotsSection";
import BannerSubNav from "@/components/banner/BannerSubNav";

import PopupStatusPage from "./PopupStatusPage";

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

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/banner/popup-history: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=popup-status > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,popup-status");
    const page = await BannerPopupHistoryPage(props);
    expect(isValidElement(page) && page.type).toBe(PopupStatusPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,popups");
    const page = await BannerPopupHistoryPage(props);
    expect(isValidElement(page) && page.type).not.toBe(PopupStatusPage);
    expect(findElement(page, BannerSubNav)).not.toBeNull();
    expect(findElement(page, AppOpenPopupStatusTable)).not.toBeNull();
    expect(findElement(page, BannerInactiveSlotsSection)).not.toBeNull();
  });
});
