import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import TransactionsRoutePage from "@/app/(admin)/(others-pages)/transactions/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import TransactionsManagement from "@/components/transaction/TransactionsManagement";

import TransactionsPage from "./TransactionsPage";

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
  const p = node.props as { children?: ReactNode; fallback?: ReactNode };
  return findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/transactions: the design-mix switch (#4199)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=transactions > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,transactions");
    const page = await TransactionsRoutePage(props);
    expect(findElement(page, TransactionsPage)).not.toBeNull();
    expect(findElement(page, TransactionsManagement)).toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await TransactionsRoutePage(props);
    expect(findElement(page, TransactionsPage)).not.toBeNull();
  });

  it("given the piece off > then today's page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,withdraw");
    const page = await TransactionsRoutePage(props);
    expect(findElement(page, TransactionsPage)).toBeNull();
    expect(findElement(page, TransactionsManagement)).not.toBeNull();
    expect(findElement(page, ConversionSubNav)).not.toBeNull();
    const crumb = findElement(page, PageBreadcrumb);
    expect(
      (crumb?.props as { pageTitle?: string } | undefined)?.pageTitle,
    ).toBe("Transactions");
  });

  it("given the variable unset > then today's page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await TransactionsRoutePage(props);
    expect(findElement(page, TransactionsPage)).toBeNull();
    expect(findElement(page, TransactionsManagement)).not.toBeNull();
  });
});
