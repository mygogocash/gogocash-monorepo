import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({
  getCameraPermissionsAsync: vi.fn(),
  getMediaLibraryPermissionsAsync: vi.fn(),
  requestCameraPermissionsAsync: vi.fn(),
  requestMediaLibraryPermissionsAsync: vi.fn(),
}));
vi.mock("expo-image-picker", () => picker);

import {
  mapImagePickerPermissionToPeek,
  peekMediaPermissionStatus,
} from "@mobile/consent/peekMediaPermissionStatus";

/*
 * Moved with the function from the GoGoSpend media-permission suite (#2651)
 * when the tracker left the member app (#6834). The consent checklist's
 * Camera & photos row is the caller now.
 */
describe("peekMediaPermissionStatus mapping", () => {
  it.each([
    ["granted", "granted"],
    ["limited", "granted"],
    ["denied", "denied"],
    ["undetermined", "undetermined"],
  ] as const)("maps image-picker status %s → %s", (input, expected) => {
    expect(mapImagePickerPermissionToPeek(input)).toBe(expected);
  });
});

describe("peekMediaPermissionStatus reads without prompting", () => {
  beforeEach(() => {
    for (const fn of Object.values(picker)) fn.mockReset();
  });

  it("camera > reads the camera permission only, and never asks", async () => {
    picker.getCameraPermissionsAsync.mockResolvedValue({ status: "denied" });
    await expect(peekMediaPermissionStatus("camera")).resolves.toBe("denied");
    expect(picker.getCameraPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(picker.getMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it("library > reads the photo-library permission only, and never asks", async () => {
    picker.getMediaLibraryPermissionsAsync.mockResolvedValue({ status: "limited" });
    await expect(peekMediaPermissionStatus("library")).resolves.toBe("granted");
    expect(picker.getMediaLibraryPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(picker.getCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    expect(picker.requestMediaLibraryPermissionsAsync).not.toHaveBeenCalled();
  });

  it("given the native read throws > answers unavailable", async () => {
    picker.getCameraPermissionsAsync.mockRejectedValue(new Error("no module"));
    await expect(peekMediaPermissionStatus("camera")).resolves.toBe("unavailable");
  });
});

describe("media permission cold-start contract (#2651)", () => {
  const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const read = (relativePath: string) =>
    readFileSync(resolve(mobileRoot, relativePath), "utf8");

  it("root layout never primes camera/photos on launch", () => {
    const layout = read("app/_layout.tsx");
    expect(layout).not.toContain("peekMediaPermissionStatus");
    expect(layout).not.toContain("requestCameraPermissionsAsync");
    expect(layout).not.toContain("requestMediaLibraryPermissionsAsync");
  });

  it("the image-picker plugin keeps the microphone off", () => {
    expect(read("app.config.js")).toContain("microphonePermission: false");
  });
});
