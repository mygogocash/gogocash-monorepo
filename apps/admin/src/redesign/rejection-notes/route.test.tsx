import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RejectionNotesRoute from "@/app/(admin)/(others-pages)/conversion/rejection-notes/page";
import RejectionNotesPanel from "@/components/conversion/RejectionNotesPanel";

import RejectionNotesPage from "./RejectionNotesPage";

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

describe("/conversion/rejection-notes: the design-mix switch (#4204)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=rejection-notes > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rejection-notes");
    const page = await RejectionNotesRoute(props);
    expect(isValidElement(page) && page.type).toBe(RejectionNotesPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await RejectionNotesRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RejectionNotesPage);
    expect(findElement(page, RejectionNotesPanel)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,untagged");
    const page = await RejectionNotesRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(RejectionNotesPage);
    expect(findElement(page, RejectionNotesPanel)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await RejectionNotesRoute(props);
    expect(isValidElement(page) && page.type).toBe(RejectionNotesPage);
  });
});
