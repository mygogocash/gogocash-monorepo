// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/redesign/quest-tasks/QuestTasksPage", () => ({
  default: function MockQuestTasksPage() {
    return <div data-testid="quest-tasks-redesign">Quest tasks redesign</div>;
  },
}));

import QuestTasksRoutePage from "@/app/(admin)/(others-pages)/quest/tasks/page";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/tasks design mix (#4250)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=quest-tasks > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    const { getByTestId, queryByText } = render(<QuestTasksRoutePage />);
    expect(getByTestId("quest-tasks-redesign")).toBeTruthy();
    expect(queryByText("Classic")).toBeNull();
  });

  it("given the piece unset > then the blank classic stub", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-home");
    const { container, queryByTestId } = render(<QuestTasksRoutePage />);
    expect(container.innerHTML).toBe("");
    expect(queryByTestId("quest-tasks-redesign")).toBeNull();
  });

  it("given all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const { getByTestId } = render(<QuestTasksRoutePage />);
    expect(getByTestId("quest-tasks-redesign")).toBeTruthy();
  });
});
