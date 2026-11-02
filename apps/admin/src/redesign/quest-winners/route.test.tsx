// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/redesign/quest-winners/QuestWinnersPage", () => ({
  default: function MockQuestWinnersPage() {
    return <div data-testid="quest-winners-redesign">Winners redesign</div>;
  },
}));

import QuestWinnersRoutePage, {
  metadata,
} from "@/app/(admin)/(others-pages)/quest/winners/page";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/winners design mix (#4251)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-winners > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-winners");
    const { getByTestId } = render(<QuestWinnersRoutePage />);
    expect(getByTestId("quest-winners-redesign")).toBeTruthy();
  });

  it("given the piece unset > then the classic blank page, unchanged", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    const { container, queryByTestId } = render(<QuestWinnersRoutePage />);
    expect(container.innerHTML).toBe("");
    expect(queryByTestId("quest-winners-redesign")).toBeNull();
    expect(metadata.title).toBe("Winners | GoGoCash Admin");
  });

  it("given no design mix at all > then blank (fails closed)", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const { container } = render(<QuestWinnersRoutePage />);
    expect(container.innerHTML).toBe("");
  });

  it("given all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const { getByTestId } = render(<QuestWinnersRoutePage />);
    expect(getByTestId("quest-winners-redesign")).toBeTruthy();
  });
});
