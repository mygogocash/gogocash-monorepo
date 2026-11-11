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
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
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
import { describeError } from "./errorCases";
import ErrorLine from "./ErrorLine";
import { CaptureError } from "./maskedCapture";
import { resetBuildShaForTests } from "./problemReport";
import { resetProblemReportSendForTests } from "./problemReportSend";
import ReportProblem from "./ReportProblem";

const REF = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const SHOT = pngDataUrl();
/** Pieces of the picture that must never reach the clipboard, a log or the page's text. */
const PIECES = [SHOT.slice(40, 90), SHOT.slice(-60)];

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

function refusal(status: number, body: Record<string, unknown>) {
  return new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_RESPONSE,
    undefined,
    undefined,
    {
      status,
      statusText: "",
      data: { statusCode: status, timestamp: "now", path: "/x", ...body },
      headers: new AxiosHeaders({ "x-request-id": REF }),
      config: { headers: new AxiosHeaders() },
    },
  );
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

/** The panel's own status line (the error line above it has one too). */
const statusWith = (words: RegExp | string) => {
  const line = screen.getByText(words);
  expect(line).toHaveAttribute("role", "status");
  return line;
};
const addButton = () =>
  screen.getByRole("button", {
    name: /^(Add a screenshot|Capturing…|Retake screenshot)$/,
  });
const preview = () =>
  screen.getByRole("img", { name: /^Screenshot of this page/ });
const send = () => screen.getByRole("button", { name: "Send to Super Admin" });

/** A capture the test finishes by hand, so the state in between can be read. */
function pendingCapture() {
  let settle: (outcome: { shot: unknown } | { fail: unknown }) => void = () =>
    undefined;
  capture.captureMaskedScreenshot.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      settle = (outcome) =>
        "fail" in outcome ? reject(outcome.fail) : resolve(outcome.shot);
    }),
  );
  return (outcome: { shot: unknown } | { fail: unknown }) =>
    act(async () => {
      settle(outcome);
    });
}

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

describe("taking the picture", () => {
  it("is done only when pressed, and sends nothing: not a request, not a beacon, not the clipboard", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    fetchSpy.mockClear();

    await userEvent.click(addButton());

    expect(capture.captureMaskedScreenshot).toHaveBeenCalledTimes(1);
    expect(api.postProblemReport).not.toHaveBeenCalled();
    expect(navigator.sendBeacon).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("reads the page in the press itself, before the panel says Capturing…, so the picture is of the page as it was", async () => {
    let buttonSaid = "";
    capture.captureMaskedScreenshot.mockImplementationOnce(async () => {
      // The call that reads the page: what the panel says at this moment is
      // what a picture would show.
      buttonSaid = addButton().textContent ?? "";
      return taken();
    });
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(addButton());

    expect(buttonSaid).toBe("Add a screenshot");
    expect(addButton()).toHaveAccessibleName("Retake screenshot");
  });

  it("says Capturing… while it runs, keeps focus on the button, and ignores a second press", async () => {
    const finish = pendingCapture();
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();

    await user.click(addButton());

    const busy = screen.getByRole("button", { name: "Capturing…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).not.toBeDisabled();
    expect(document.activeElement).toBe(busy);
    statusWith("Capturing the page…");
    await user.click(busy);
    await user.click(busy);
    expect(capture.captureMaskedScreenshot).toHaveBeenCalledTimes(1);
    await finish({ shot: taken() });
  });

  it("holds Send while the picture is being taken, so the report never goes without the picture the admin is waiting for", async () => {
    const finish = pendingCapture();
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());

    expect(send()).toHaveAttribute("aria-disabled", "true");
    await user.click(send());
    expect(api.postProblemReport).not.toHaveBeenCalled();

    await finish({ shot: taken() });
    expect(send()).not.toHaveAttribute("aria-disabled", "true");
    await user.click(send());
    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
    expect(
      (api.postProblemReport.mock.calls[0][0] as { screenshot: string })
        .screenshot,
    ).toBe(SHOT);
  });

  it("shows the picture it took, says how many places were covered, and that nothing is sent yet", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(addButton());

    const image = preview();
    expect(image).toHaveAttribute("src", SHOT);
    expect(image.tagName).toBe("IMG");
    const figure = image.closest("figure") as HTMLElement;
    expect(figure).toHaveTextContent("Personal data is covered in 3 places.");
    expect(figure).toHaveTextContent("Check it before you send.");
    expect(figure).toHaveTextContent(
      "Nothing is sent until you press Send to Super Admin.",
    );
    statusWith(/Screenshot added\./);
    // The button now offers a new one, and is where focus stays.
    expect(addButton()).toHaveAccessibleName("Retake screenshot");
    expect(document.activeElement).toBe(addButton());
  });

  it("says so, and asks the admin to look, when nothing on the page was marked", async () => {
    capture.captureMaskedScreenshot.mockResolvedValue(
      taken({ coveredCount: 0 }),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(addButton());

    const figure = preview().closest("figure") as HTMLElement;
    expect(figure).toHaveTextContent("Nothing on this page is marked");
    expect(figure).toHaveTextContent("Check the picture before you send it.");
    expect(figure).not.toHaveTextContent("covered in");
  });

  it("says one place, not one places", async () => {
    capture.captureMaskedScreenshot.mockResolvedValue(
      taken({ coveredCount: 1 }),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(addButton());

    expect(preview().closest("figure")).toHaveTextContent(
      "Personal data is covered in 1 place.",
    );
  });

  it("takes a new picture when asked to retake, and shows only that one", async () => {
    const second = pngDataUrl({ width: 800, height: 600 });
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    capture.captureMaskedScreenshot.mockResolvedValueOnce(
      taken({ dataUrl: second }),
    );

    await user.click(addButton());

    expect(capture.captureMaskedScreenshot).toHaveBeenCalledTimes(2);
    expect(
      screen.getAllByRole("img", { name: /^Screenshot of this page/ }),
    ).toHaveLength(1);
    expect(preview()).toHaveAttribute("src", second);
  });
});

describe("dropping the picture", () => {
  it("removes it, says so, and puts focus back on Add a screenshot", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());

    await user.click(screen.getByRole("button", { name: "Remove screenshot" }));

    expect(
      screen.queryByRole("img", { name: /^Screenshot of this page/ }),
    ).toBeNull();
    statusWith("Screenshot removed.");
    expect(addButton()).toHaveAccessibleName("Add a screenshot");
    expect(document.activeElement).toBe(addButton());
  });

  it("is forgotten when a new error arrives in the same place (a toast replaced under its id): it shows the old page", async () => {
    const first = conflict();
    const view = render(
      <ReportProblem error={first} shown={describeError(first)} />,
    );
    await openPanel();
    await userEvent.click(addButton());
    expect(preview()).toBeInTheDocument();

    const next = { ...conflict(), status: 404, data: { statusCode: 404 } };
    view.rerender(<ReportProblem error={next} shown={describeError(next)} />);

    // The panel stays open; only the picture of the old page goes.
    expect(
      screen.queryByRole("img", { name: /^Screenshot of this page/ }),
    ).toBeNull();
    expect(addButton()).toHaveAccessibleName("Add a screenshot");
  });
});

describe("when the capture fails", () => {
  it.each([
    ["the page is too large", new CaptureError("pageTooLarge")],
    ["the browser cannot", new CaptureError("unsupported")],
    ["the picture is too large", new CaptureError("pictureTooLarge")],
    ["the check for personal data fails", new CaptureError("maskFailed")],
  ])(
    "says why in plain words when %s, and keeps Copy for AI and Send working",
    async (_name, failure) => {
      capture.captureMaskedScreenshot.mockRejectedValue(failure);
      render(<ErrorLine error={conflict()} />);
      await openPanel();

      await userEvent.click(addButton());

      const status = statusWith(/Could not add a screenshot\./);
      expect(status).toHaveTextContent(failure.message);
      expect(
        screen.queryByRole("img", { name: /^Screenshot of this page/ }),
      ).toBeNull();
      expect(addButton()).toHaveAccessibleName("Add a screenshot");
      expect(screen.getByRole("button", { name: "Copy for AI" })).toBeEnabled();
      expect(send()).not.toHaveAttribute("aria-disabled", "true");
    },
  );

  it("never shows a browser's own words for something that is not a capture error", async () => {
    capture.captureMaskedScreenshot.mockRejectedValue(
      new Error("GPU process crashed at /Users/somchai/secret.so"),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(addButton());

    const status = statusWith(/Could not add a screenshot\./);
    expect(status).toHaveTextContent("could not be captured");
    expect(status).not.toHaveTextContent(/GPU|somchai|secret/);
  });

  it("keeps the picture the admin already has when a retake fails, and sends that one", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    capture.captureMaskedScreenshot.mockRejectedValueOnce(
      new CaptureError("pageTooLarge"),
    );

    await user.click(addButton());

    statusWith(/Could not add a screenshot\./);
    expect(preview()).toHaveAttribute("src", SHOT);
    await user.click(send());
    expect(
      (api.postProblemReport.mock.calls[0][0] as { screenshot: string })
        .screenshot,
    ).toBe(SHOT);
  });

  it("can be tried again after a failure", async () => {
    capture.captureMaskedScreenshot.mockRejectedValueOnce(
      new CaptureError("failed"),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());

    await user.click(addButton());

    expect(preview()).toHaveAttribute("src", SHOT);
  });
});

describe("Copy for AI", () => {
  // Static `userEvent.click`, not `userEvent.setup()`: setup replaces
  // `navigator.clipboard` with its own stub, and `writeText` would never see the copy.
  it("never holds the picture, whether one was taken or not", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    await userEvent.click(screen.getByRole("button", { name: "Copy for AI" }));
    const without = writeText.mock.calls[0][0] as string;

    await userEvent.click(addButton());
    await userEvent.click(screen.getByRole("button", { name: "Copy for AI" }));

    const withShot = writeText.mock.calls[1][0] as string;
    expect(typeof withShot).toBe("string");
    expect(withShot).not.toContain("data:image");
    for (const piece of PIECES) expect(withShot).not.toContain(piece);
    // The same report, line for line, apart from the moment it was written.
    const withoutTime = (text: string) =>
      text.split("\n").filter((line) => !line.startsWith("- Time"));
    expect(withoutTime(withShot)).toEqual(withoutTime(without));
    expect(api.postProblemReport).not.toHaveBeenCalled();
  });

  it("is not changed by a picture in what it says about itself", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    await userEvent.click(addButton());
    await userEvent.click(screen.getByRole("button", { name: "Copy for AI" }));

    expect(writeText.mock.calls[0][0]).toContain(
      "This report was only copied: nothing was sent.",
    );
  });
});

describe("Send to Super Admin", () => {
  it("posts the picture with the report, once, and says Sent", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());

    await user.click(send());

    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
    const body = api.postProblemReport.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(body.screenshot).toBe(SHOT);
    expect(body.report).toMatch(/^## GoGoCash admin problem report\n/);
    expect(Object.keys(body).sort()).toEqual(
      ["error_code", "report", "request_id", "route", "screenshot"].sort(),
    );
    expect(
      await screen.findByText(/Sent to a Super Admin\./),
    ).toBeInTheDocument();
  });

  it("posts no screenshot key at all when none was taken", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(send());

    const body = api.postProblemReport.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(Object.keys(body).sort()).toEqual(
      ["error_code", "report", "request_id", "route"].sort(),
    );
  });

  it("posts none after the picture was removed", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    await user.click(screen.getByRole("button", { name: "Remove screenshot" }));

    await user.click(send());

    expect(
      "screenshot" in (api.postProblemReport.mock.calls[0][0] as object),
    ).toBe(false);
  });

  it("posts the picture the admin retook, not the first", async () => {
    const second = pngDataUrl({ width: 800, height: 600 });
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    capture.captureMaskedScreenshot.mockResolvedValueOnce(
      taken({ dataUrl: second }),
    );
    await user.click(addButton());

    await user.click(send());

    expect(
      (api.postProblemReport.mock.calls[0][0] as { screenshot: string })
        .screenshot,
    ).toBe(second);
  });

  it("keeps the picture when the send fails, so it can be pressed again with it", async () => {
    api.postProblemReport.mockRejectedValueOnce(
      refusal(503, {
        message: "The report could not be sent. Nothing was sent.",
        code: "PROBLEM_REPORT_SEND_FAILED",
      }),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    await user.click(send());
    expect(await screen.findByText(/Could not send\./)).toBeInTheDocument();
    expect(preview()).toHaveAttribute("src", SHOT);

    await user.click(send());

    expect(api.postProblemReport).toHaveBeenCalledTimes(2);
    expect(
      (api.postProblemReport.mock.calls[1][0] as { screenshot: string })
        .screenshot,
    ).toBe(SHOT);
  });

  it.each([
    [
      413,
      "PROBLEM_REPORT_SCREENSHOT_TOO_LARGE",
      "The screenshot is too large to send (over 2 MB). Nothing was sent. Remove the screenshot and send the report without it.",
    ],
    [
      400,
      "PROBLEM_REPORT_SCREENSHOT_INVALID",
      "The screenshot is not a PNG image, so it was not sent. Nothing was sent. Remove it and capture it again.",
    ],
  ])(
    "shows the server's own words when it refuses the screenshot (%s %s)",
    async (status, code, message) => {
      api.postProblemReport.mockRejectedValueOnce(
        refusal(status, { message, code }),
      );
      render(<ErrorLine error={conflict()} />);
      await openPanel();
      const user = userEvent.setup();
      await user.click(addButton());

      await user.click(send());

      const outcome = await screen.findByText(/Could not send\./);
      expect(outcome).toHaveTextContent(message);
      expect(screen.getByText(`HTTP ${status} · ${code}`)).toBeInTheDocument();
      // The picture is still there to remove.
      expect(
        screen.getByRole("button", { name: "Remove screenshot" }),
      ).toBeInTheDocument();
    },
  );

  it("does not put the picture in the words it shows or in what it logs", async () => {
    const logged: string[] = [];
    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
    }
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(addButton());
    await user.click(send());

    const page = document.body.textContent ?? "";
    for (const piece of PIECES) {
      expect(page).not.toContain(piece);
      expect(logged.join("\n")).not.toContain(piece);
    }
  });
});

describe("the preview", () => {
  it("is an image with a name, not a control, and holds the picture and nothing else", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    await userEvent.click(addButton());

    const figure = preview().closest("figure") as HTMLElement;
    const buttons = within(figure).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Remove screenshot",
    ]);
    expect(preview()).toHaveAccessibleName(
      "Screenshot of this page with personal data covered",
    );
    expect(figure.querySelectorAll("img")).toHaveLength(1);
  });
});
