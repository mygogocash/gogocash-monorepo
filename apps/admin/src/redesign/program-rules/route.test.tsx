import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProgrammeRulesPage from "@/app/(admin)/(others-pages)/brands/programme-rules/page";
import ProgrammeRulesReport from "@/components/offer/ProgrammeRulesReport";

import ProgramRulesPage from "./ProgramRulesPage";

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

describe("/brands/programme-rules: the design-mix switch (#4225)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=program-rules > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,program-rules");
    const page = await ProgrammeRulesPage(props);
    expect(isValidElement(page) && page.type).toBe(ProgramRulesPage);
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,commission");
    const page = await ProgrammeRulesPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ProgramRulesPage);
    expect(findElement(page, ProgrammeRulesReport)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ProgrammeRulesPage(props);
    expect(isValidElement(page) && page.type).toBe(ProgramRulesPage);
  });
});
