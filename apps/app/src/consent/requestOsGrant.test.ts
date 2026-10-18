import { beforeEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({
  getCameraPermissionsAsync: vi.fn(),
  getMediaLibraryPermissionsAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
  requestMediaLibraryPermissionsAsync: vi.fn(async () => ({ status: "granted" })),
}));
const tracking = vi.hoisted(() => ({ requestTrackingPermissionsAsync: vi.fn(async () => ({ status: "granted" })) }));
vi.mock("expo-image-picker", () => picker);
vi.mock("expo-tracking-transparency", () => tracking);

import { requestOsGrant } from "@mobile/consent/requestOsGrant";

describe("requestOsGrant (design-guide Settings, owner 2026-10-18)", () => {
  beforeEach(() => {
    for (const fn of [...Object.values(picker), tracking.requestTrackingPermissionsAsync]) fn.mockClear();
  });

  it("media > given neither asked yet > asks for the camera, then the photo library", async () => {
    picker.getCameraPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    picker.getMediaLibraryPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    await requestOsGrant("media");
    expect(picker.requestCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(picker.requestMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("media > given the camera already answered > asks only for the photo library", async () => {
    picker.getCameraPermissionsAsync.mockResolvedValue({ status: "denied" });
    picker.getMediaLibraryPermissionsAsync.mockResolvedValue({ status: "undetermined" });
    await requestOsGrant("media");
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("tracking > given the tap > shows the App Tracking Transparency prompt", async () => {
    await requestOsGrant("tracking");
    expect(tracking.requestTrackingPermissionsAsync).toHaveBeenCalledTimes(1);
  });

  it("given the native module throws > resolves quietly so the row can re-read its status", async () => {
    picker.getCameraPermissionsAsync.mockRejectedValue(new Error("no module"));
    await expect(requestOsGrant("media")).resolves.toBeUndefined();
  });
});
