// @vitest-environment happy-dom
/**
 * "Add a screenshot" in Report this problem (#5710 E4): the optional step that
 * adds a masked picture of the page to Send to Super Admin. What it must hold
 * to, each pinned here: it is offered only while Send is; the picture is made
 * only when pressed and stays in the browser until Send is pressed; Copy for AI
 * never carries it; Send posts it with the report and without it posts no
 * `screenshot` key at all; the admin sees it first and can drop it; and a
 * capture that fails says so in plain words and costs nothing else. The
 * capture itself (`maskedCapture.ts`) is stood in for: its tests and the
 * Playwright check (`e2e/width-harness/masked-capture.spec.ts`) own the pixels.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchProblemReportAvailability: vi.fn(),
  postProblemReport: vi.fn(),
}));
vi.mock("@/lib/problemReportsApi", () => api);

const capture = vi.hoisted(() => ({ captureMaskedScreenshot: vi.fn() }));
vi.mock("./maskedCapture", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./maskedCapture")>()),
  captureMaskedScreenshot: capture.captureMaskedScreenshot,
}));

import { clearProblemLog } from "@/lib/diagnostics/problemLog";

import { pngDataUrl } from "../testing/pngFixture";
import ErrorLine from "./ErrorLine";
import { resetBuildShaForTests } from "./problemReport";
import { resetProblemReportSendForTests } from "./problemReportSend";

const REF = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const SHOT = pngDataUrl();

function conflict() {
  return {
    status: 409,
    data: {
      statusCode: 409,
      message: "Someone changed it since you opened it.",
      code: "OFFER_CHANGED",
      timestamp: "2026-11-10T07:03:22.000Z",
      path: "/admin/brands/x",
    },
    headers: { "x-request-id": REF },
  };
}

/** What a good capture gives back. */
function taken(overrides: Record<string, unknown> = {}) {
  return {
    dataUrl: SHOT,
    width: 2560,
    height: 1600,
    bytes: 1234,
    coveredCount: 3,
    ...overrides,
  };
}

let writeText: ReturnType<typeof vi.fn>;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // The capture is off unless the build says exactly "1" (review of #6098,
  // H1); these tests are about the capture, so they turn it on. The suite
  // "while the capture switch is off" turns it off again.
  vi.stubEnv("NEXT_PUBLIC_ENABLE_MASKED_CAPTURE", "1");
  clearProblemLog();
  resetBuildShaForTests();
  resetProblemReportSendForTests();
  vi.clearAllMocks();
  api.fetchProblemReportAvailability.mockResolvedValue({ available: true });
  api.postProblemReport.mockResolvedValue({ ok: true, report_id: "r1" });
  capture.captureMaskedScreenshot.mockResolvedValue(taken());
  writeText = vi.fn(async () => {});
  fetchSpy = vi.fn(async () => ({
    ok: true,
    json: async () => ({ commit: "54454f3e1afd" }),
  }));
  vi.stubGlobal("navigator", {
    ...navigator,
    onLine: true,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    clipboard: { writeText },
    sendBeacon: vi.fn(() => true),
  });
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPanel() {
  await act(async () => {
    (
      screen.getByRole("button", { name: "Report this problem" }) as HTMLElement
    ).click();
  });
}

const addButton = () =>
  screen.getByRole("button", {
    name: /^(Add a screenshot|Capturing…|Retake screenshot)$/,
  });
const send = () => screen.getByRole("button", { name: "Send to Super Admin" });

describe("while the capture switch is off (the default)", () => {
  it("offers no screenshot, says nothing about one, and sends the E7 body", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_MASKED_CAPTURE", "");
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    expect(
      screen.queryByRole("button", { name: /screenshot|Capturing/i }),
    ).toBeNull();
    expect(screen.queryByText(/Add a screenshot is optional/)).toBeNull();
    await act(async () => {
      send().click();
    });

    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
    expect(api.postProblemReport.mock.calls[0][0]).not.toHaveProperty(
      "screenshot",
    );
    expect(capture.captureMaskedScreenshot).not.toHaveBeenCalled();
  });
});

describe("when Send is offered", () => {
  it("offers Add a screenshot beside it, and says what it does and does not do", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    const add = addButton();
    expect(add.parentElement).toBe(send().parentElement);
    expect(add).toHaveClass("h-9");
    const caption = screen.getByText(/Add a screenshot is optional\./);
    expect(caption).toHaveTextContent(
      "Personal data the pages mark is covered",
    );
    expect(caption).toHaveTextContent("pictures are left out");
    expect(caption).toHaveTextContent("only with the report");
    expect(caption).toHaveTextContent("Copy for AI never includes it");
    // Opening the panel took no picture.
    expect(capture.captureMaskedScreenshot).not.toHaveBeenCalled();
  });

  it("is not offered when no address is set, where Copy for AI is the only button", async () => {
    api.fetchProblemReportAvailability.mockResolvedValue({ available: false });
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    expect(
      screen.queryByRole("button", { name: /screenshot|Capturing/i }),
    ).toBeNull();
    expect(screen.queryByText(/Add a screenshot is optional/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy for AI" }),
    ).toBeInTheDocument();
  });
});
