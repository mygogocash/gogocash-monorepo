// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import QuestHomeRoute from "@/app/(admin)/(others-pages)/quest/home/page";
import QuestHomePage from "./QuestHomePage";

vi.mock("./QuestHomePage", () => ({
  default: function MockQuestHomePage() {
    return <div data-testid="quest-home-redesign">Quest home redesign</div>;
  },
}));

vi.mock("@/lib/nextAppPageProps", () => ({
  awaitPageDynamicProps: async () => undefined,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/home: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-home > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-home");
    const { getByTestId } = render(<QuestHomeRoute />);
    expect(getByTestId("quest-home-redesign")).toBeTruthy();
    expect(QuestHomePage).toBeTypeOf("function");
  });

  it("given the piece off > then the blank classic page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,floating-widget");
    const { container, queryByTestId } = render(<QuestHomeRoute />);
    expect(queryByTestId("quest-home-redesign")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const { getByTestId } = render(<QuestHomeRoute />);
    expect(getByTestId("quest-home-redesign")).toBeTruthy();
  });
});
