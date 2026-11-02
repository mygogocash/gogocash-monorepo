// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import CreateQuestRoute from "@/app/(admin)/(others-pages)/quest/create/page";

vi.mock("@/redesign/create-quest/CreateQuestPage", () => ({
  default: function MockCreateQuestPage() {
    return <div data-testid="create-quest-redesign">Create quest redesign</div>;
  },
}));

vi.mock("@/app/(admin)/(others-pages)/quest/QuestPageClient", () => ({
  default: function MockClassic() {
    return <div data-testid="create-quest-classic">Classic create quest</div>;
  },
}));

vi.mock("@/components/common/PageBreadCrumb", () => ({
  default: function Breadcrumb() {
    return <div>breadcrumb</div>;
  },
}));

vi.mock("@/components/quest/QuestSubNav", () => ({
  default: function SubNav() {
    return <div>subnav</div>;
  },
}));

vi.mock("@/lib/nextAppPageProps", () => ({
  awaitPageDynamicProps: async () => undefined,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/create: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=create-quest > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,create-quest");
    const ui = await CreateQuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("create-quest-redesign")).toBeTruthy();
    expect(screen.queryByTestId("create-quest-classic")).toBeNull();
  });

  it("given the piece off > then the classic page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-list");
    const ui = await CreateQuestRoute({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    render(ui);
    expect(screen.getByTestId("create-quest-classic")).toBeTruthy();
    expect(screen.queryByTestId("create-quest-redesign")).toBeNull();
  });
});
