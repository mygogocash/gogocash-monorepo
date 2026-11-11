// @vitest-environment happy-dom
/**
 * #5862 P-L1: the catalog picture upload refuses a file that is not a PNG,
 * JPEG or WebP (400), a country team (403) and a burst (429). The banner
 * panel shows the server's own words for each, never a generic line.
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  uploadStoreBannerPicture: vi.fn(),
}));

vi.mock("./bannerApi", () => ({
  uploadStoreBannerPicture: api.uploadStoreBannerPicture,
}));

import StoreBannersPanel from "./StoreBannersPanel";
import { FIXTURE_LIST } from "./bannerFixtures";
import { draftFromBanner } from "./bannerModel";

const URL_STUBS = {
  createObjectURL: () => "blob:preview/1",
  revokeObjectURL: () => {},
} as const;
const realUrlMethods = Object.keys(URL_STUBS).map(
  (key) => [key, Object.getOwnPropertyDescriptor(URL, key)] as const,
);

beforeEach(() => {
  // happy-dom has no URL.createObjectURL; a picked file's preview needs one.
  for (const [key, stub] of Object.entries(URL_STUBS)) {
    Object.defineProperty(URL, key, {
      configurable: true,
      writable: true,
      value: vi.fn(stub),
    });
  }
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  for (const [key, real] of realUrlMethods) {
    if (real) Object.defineProperty(URL, key, real);
    else Reflect.deleteProperty(URL, key);
  }
});

function renderPanel() {
  return render(
    <StoreBannersPanel
      open
      mode="edit"
      draft={draftFromBanner(FIXTURE_LIST[0]!)}
      onChange={() => {}}
      onClose={() => {}}
      onSave={() => {}}
      pictureWaiting={false}
    />,
  );
}

function pickPicture() {
  const file = new File(["x"], "hero.png", { type: "image/png" });
  fireEvent.change(screen.getByLabelText("Picture"), {
    target: { files: [file] },
  });
}

/** What the admin axios client rejects with: the server's response. */
function serverRefusal(status: number, body: Record<string, unknown>) {
  return { status, data: { statusCode: status, ...body } };
}

describe("StoreBannersPanel: the picture upload shows the server's words (#5862)", () => {
  it.each([
    [
      "400 for a file that is not a picture",
      serverRefusal(400, {
        message:
          "Choose a PNG, JPEG or WebP picture. This file is not one, so nothing was uploaded.",
      }),
      "Choose a PNG, JPEG or WebP picture. This file is not one, so nothing was uploaded.",
    ],
    [
      "403 for a country team",
      serverRefusal(403, {
        message: "Country teams cannot change worldwide brand settings.",
      }),
      "Country teams cannot change worldwide brand settings.",
    ],
    [
      "429 for too many uploads",
      serverRefusal(429, {
        code: "RATE_LIMITED",
        message:
          "You're making requests too quickly. Please wait a moment and try again.",
        retry_after_seconds: 42,
      }),
      "You're making requests too quickly. Please wait a moment and try again.",
    ],
  ])("given %s > then the panel shows it", async (_label, refusal, words) => {
    api.uploadStoreBannerPicture.mockRejectedValue(refusal);
    renderPanel();

    pickPicture();

    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText(/Could not upload this picture/)).toBeNull();
    expect(api.uploadStoreBannerPicture).toHaveBeenCalledTimes(1);
  });
});
