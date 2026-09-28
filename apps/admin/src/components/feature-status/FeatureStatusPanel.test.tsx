// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const hook = vi.hoisted(() => ({ useFeatureStatus: vi.fn() }));
vi.mock("@/lib/api/featureStatusApi", () => hook);

import FeatureStatusPanel from "./FeatureStatusPanel";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FeatureStatusPanel (#2886)", () => {
  it("lists each switch in plain words, with the reason for the ones that are off", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: false,
      data: [
        {
          key: "notification_campaign_sending",
          label: "Send notification campaigns",
          enabled: false,
          whenOff: "Engineering turns sending on after a dry run.",
        },
        {
          key: "quest_revisions",
          label: "Change a running quest's rewards",
          enabled: true,
          whenOff: "Create a new quest.",
        },
      ],
    });
    render(<FeatureStatusPanel />);

    expect(screen.getByText("Send notification campaigns")).toBeTruthy();
    expect(screen.getByText("Not available yet")).toBeTruthy();
    expect(
      screen.getByText("Engineering turns sending on after a dry run."),
    ).toBeTruthy();
    expect(screen.getByText("Available")).toBeTruthy();
    // An available feature needs no "when off" explanation.
    expect(screen.queryByText("Create a new quest.")).toBeNull();
  });

  it("says so when the status cannot be read", () => {
    hook.useFeatureStatus.mockReturnValue({
      isLoading: false,
      isError: true,
      refetch: vi.fn(),
    });
    render(<FeatureStatusPanel />);
    expect(screen.getByText("Could not load feature status")).toBeTruthy();
  });
});
