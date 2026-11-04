import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import GoGoPassRoute from "@/app/(admin)/(others-pages)/gogopass/page";
import PageBreadcrumb from "@/components/common/PageBreadCrumb";

import GoGoPassPage from "./GoGoPassPage";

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

function textOf(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!isValidElement(node)) return "";
  return textOf((node.props as { children?: ReactNode }).children);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

const ROUTE_SOURCE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../app/(admin)/(others-pages)/gogopass/page.tsx",
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/gogopass: the design-mix switch (#4214)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=gogopass > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,gogopass");
    const page = await GoGoPassRoute(props);
    expect(isValidElement(page) && page.type).toBe(GoGoPassPage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await GoGoPassRoute(props);
    expect(isValidElement(page) && page.type).toBe(GoGoPassPage);
  });

  it("given the piece off > then the classic shell, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await GoGoPassRoute(props);
    expect(isValidElement(page) && page.type).not.toBe(GoGoPassPage);
    expect(findElement(page, PageBreadcrumb)).not.toBeNull();
    expect(textOf(page)).toContain("Membership program");
  });

  it("given NEXT_PUBLIC_ENABLE_GOGOPASS=0 and the piece on > then not found", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "gogopass");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    await expect(GoGoPassRoute(props)).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("given NEXT_PUBLIC_ENABLE_GOGOPASS=0 and the piece off > then not found", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    await expect(GoGoPassRoute(props)).rejects.toThrow(
      "NEXT_HTTP_ERROR_FALLBACK;404",
    );
  });

  it("the switch line sits after the GoGoPass feature check", () => {
    const src = readFileSync(ROUTE_SOURCE, "utf8");
    const guard = src.indexOf("if (!isGoGoPassEnabled()) notFound();");
    const swap = src.indexOf(
      'if (isAdminDesignMixOn("gogopass")) return <GoGoPassRedesignPage />;',
    );
    expect(guard).toBeGreaterThan(-1);
    expect(swap).toBeGreaterThan(guard);
  });
});
