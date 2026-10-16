import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import * as telemetry from "@mobile/gototrack/telemetry";
import { useGoGoTrack } from "@mobile/gototrack/useGoGoTrack";

vi.mock("@mobile/gototrack/telemetry", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/gototrack/telemetry")>();
  return {
    ...actual,
    trackGoGoTrackSettingsReturnedWithoutGrant: vi.fn(),
  };
});

function fakeDetector(granted: { value: boolean }): GoGoTrackDetector {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => granted.value),
    openUsageAccessSettings: vi.fn(async () => undefined),
    hasNotificationListenerPermission: vi.fn(async () => false),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => null),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
  };
}

function mount(granted: { value: boolean }) {
  return renderHook(() =>
    useGoGoTrack({
      merchantPackages: [],
      detector: fakeDetector(granted),
      api: { detect: vi.fn(async () => ({ matched: false })) },
    }),
  );
}

const FOREGROUND = { fromForeground: true } as const;

const emitter = vi.mocked(telemetry.trackGoGoTrackSettingsReturnedWithoutGrant);

describe("useGoGoTrack settings-return drop-off signal", () => {
  beforeEach(() => {
    emitter.mockReset();
  });

  it("emits once with attempts=1 when a request is followed by a still-denied refresh", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.refreshPermission();
    });
    expect(emitter).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.requestPermission();
      await result.current.refreshPermission(FOREGROUND);
    });

    expect(emitter).toHaveBeenCalledTimes(1);
    expect(emitter).toHaveBeenCalledWith({
      permissionType: "usage_access",
      attempts: 1,
    });
  });

  it("does not emit again on a later foreground return without a new request", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.requestPermission();
      await result.current.refreshPermission(FOREGROUND);
      await result.current.refreshPermission(FOREGROUND);
      await result.current.refreshPermission(FOREGROUND);
    });

    expect(emitter).toHaveBeenCalledTimes(1);
  });

  it("emits again, with a higher attempts count, after a fresh request", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.requestPermission();
      await result.current.refreshPermission(FOREGROUND);
      await result.current.requestPermission();
      await result.current.refreshPermission(FOREGROUND);
    });

    expect(emitter).toHaveBeenCalledTimes(2);
    expect(emitter).toHaveBeenLastCalledWith({
      permissionType: "usage_access",
      attempts: 2,
    });
  });

  it("does not emit when the grant is present on return, and clears the marker", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.requestPermission();
    });
    granted.value = true;
    await act(async () => {
      await result.current.refreshPermission(FOREGROUND);
    });
    expect(emitter).not.toHaveBeenCalled();

    // Grant later revoked: no request since, so no drop-off signal.
    granted.value = false;
    await act(async () => {
      await result.current.refreshPermission(FOREGROUND);
    });
    expect(emitter).not.toHaveBeenCalled();
  });

  it("does not emit on refresh without any request", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.refreshPermission(FOREGROUND);
      await result.current.refreshPermission(FOREGROUND);
    });

    expect(emitter).not.toHaveBeenCalled();
  });

  it("does not emit on a default (non-foreground) refresh, and keeps the attempt outstanding", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.requestPermission();
      await result.current.refreshPermission();
      await result.current.refreshPermission({ fromForeground: false });
    });
    expect(emitter).not.toHaveBeenCalled();

    // The real foreground return still counts the outstanding attempt.
    await act(async () => {
      await result.current.refreshPermission(FOREGROUND);
    });
    expect(emitter).toHaveBeenCalledTimes(1);
    expect(emitter).toHaveBeenCalledWith({
      permissionType: "usage_access",
      attempts: 1,
    });
  });

  it("clears the attempt when a default refresh observes the grant", async () => {
    const granted = { value: false };
    const { result } = mount(granted);

    await act(async () => {
      await result.current.requestPermission();
    });
    granted.value = true;
    await act(async () => {
      await result.current.refreshPermission();
    });
    granted.value = false;
    await act(async () => {
      await result.current.refreshPermission(FOREGROUND);
    });

    expect(emitter).not.toHaveBeenCalled();
  });

  it("emits exactly once when two hook instances (hub banner + grant section) both foreground-refresh after one request", async () => {
    const granted = { value: false };
    const banner = mount(granted);
    const section = mount(granted);

    await act(async () => {
      await banner.result.current.requestPermission();
    });
    await act(async () => {
      await Promise.all([
        banner.result.current.refreshPermission(FOREGROUND),
        section.result.current.refreshPermission(FOREGROUND),
      ]);
    });

    expect(emitter).toHaveBeenCalledTimes(1);
    expect(emitter).toHaveBeenCalledWith({
      permissionType: "usage_access",
      attempts: 1,
    });
  });
});
