// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/redesign/rank-prizes/RankPrizesPage", () => ({
  default: function MockRankPrizesPage() {
    return <div data-testid="rank-prizes-redesign">Rank prizes redesign</div>;
  },
}));

import RankPrizesRoutePage, {
  metadata,
} from "@/app/(admin)/(others-pages)/quest/rank-prizes/page";

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("/quest/rank-prizes design mix (#4252)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=rank-prizes > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rank-prizes");
    const { getByTestId } = render(<RankPrizesRoutePage />);
    expect(getByTestId("rank-prizes-redesign")).toBeTruthy();
  });

  it("given the piece unset > then the classic blank page, unchanged", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    const { container, queryByTestId } = render(<RankPrizesRoutePage />);
    expect(container.innerHTML).toBe("");
    expect(queryByTestId("rank-prizes-redesign")).toBeNull();
    expect(metadata.title).toBe("Rank prizes | GoGoCash Admin");
  });

  it("given the variable missing > then classic (fails closed)", () => {
    const { container } = render(<RankPrizesRoutePage />);
    expect(container.innerHTML).toBe("");
  });

  it("given all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const { getByTestId } = render(<RankPrizesRoutePage />);
    expect(getByTestId("rank-prizes-redesign")).toBeTruthy();
  });
});
