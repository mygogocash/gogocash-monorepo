// @vitest-environment happy-dom
/**
 * Send to Super Admin in "Report this problem" (#5710 E7): the button, its
 * four states (sending, sent, could not send with the Ref, and hidden when no
 * address is set), what it posts, and that it sends only when pressed. The
 * redaction itself is E3's (`ReportProblem.test.tsx`, `redact.test.ts`); here
 * the posted body is checked to carry none of the planted personal data.
 */
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findProblemReportLeaks } from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  fetchProblemReportAvailability: vi.fn(),
  postProblemReport: vi.fn(),
}));
vi.mock("@/lib/problemReportsApi", () => api);

import { clearProblemLog } from "@/lib/diagnostics/problemLog";

import ErrorLine from "./ErrorLine";
import { resetBuildShaForTests } from "./problemReport";
import { resetProblemReportSendForTests } from "./problemReportSend";
import ToastStack, { type StackToast } from "./ToastStack";

const REF = "0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10";
const SEND_REF = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const TOKEN = [
  btoa(JSON.stringify({ alg: "HS256" })).replace(/=+$/, ""),
  btoa(JSON.stringify({ sub: "66f1" })).replace(/=+$/, ""),
  btoa("signature").replace(/=+$/, ""),
].join(".");
const PLANTED: RegExp[] = [
  /somchai/i,
  /jaidee/i,
  /0812345678/,
  /example\.com/,
  /66f1c2a9e4b07d3a1c5e8f20/,
  /eyJhbGci/,
];

function conflict() {
  return {
    status: 409,
    data: {
      statusCode: 409,
      message: `Somchai Jaidee (somchai.j@example.com, 0812345678, member 66f1c2a9e4b07d3a1c5e8f20) saved first. Bearer ${TOKEN}`,
      code: "OFFER_CHANGED",
      timestamp: "2026-11-10T07:03:22.000Z",
      path: "/admin/brands/x",
    },
    headers: { "x-request-id": REF },
  };
}

/** What the server answers when the send itself fails. */
function sendFailure(
  status: number,
  body: Record<string, unknown>,
  requestId: string | null = SEND_REF,
) {
  return new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_RESPONSE,
    undefined,
    undefined,
    {
      status,
      statusText: "",
      data: { statusCode: status, timestamp: "now", path: "/x", ...body },
      headers: new AxiosHeaders(requestId ? { "x-request-id": requestId } : {}),
      config: { headers: new AxiosHeaders() },
    },
  );
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearProblemLog();
  resetBuildShaForTests();
  resetProblemReportSendForTests();
  vi.clearAllMocks();
  api.fetchProblemReportAvailability.mockResolvedValue({ available: true });
  writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", {
    ...navigator,
    onLine: true,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
    clipboard: { writeText },
    sendBeacon: vi.fn(() => true),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({ commit: "54454f3e1afd" }),
    })),
  );
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openPanel(scope: HTMLElement = document.body) {
  await act(async () => {
    (
      within(scope).getByRole("button", {
        name: "Report this problem",
      }) as HTMLButtonElement
    ).click();
  });
}

const sendButton = () =>
  screen.getByRole("button", { name: /^(Send to Super Admin|Sending…)$/ });

/** Resolves when the test lets the send finish (or fail). */
function pendingSend() {
  let settle: (outcome: { ok: true } | { fail: unknown }) => void = () => {};
  api.postProblemReport.mockReturnValueOnce(
    new Promise((resolve, reject) => {
      settle = (outcome) =>
        "fail" in outcome
          ? reject(outcome.fail)
          : resolve({ ok: true, report_id: "r1" });
    }),
  );
  return (outcome: { ok: true } | { fail: unknown }) =>
    act(async () => {
      settle(outcome);
    });
}

describe("when an address is set", () => {
  it("offers Send to Super Admin next to Copy for AI once the panel is open, and says what each does", async () => {
    render(<ErrorLine error={conflict()} />);
    expect(
      screen.queryByRole("button", { name: "Send to Super Admin" }),
    ).toBeNull();

    await openPanel();

    const send = screen.getByRole("button", { name: "Send to Super Admin" });
    const copy = screen.getByRole("button", { name: "Copy for AI" });
    expect(send.parentElement).toBe(copy.parentElement);
    expect(send).toHaveClass("h-9");
    expect(send.closest("[aria-expanded]") ?? send.parentElement).toBeTruthy();
    expect(
      screen.getByText(/Nothing is sent unless you press it\./),
    ).toBeInTheDocument();
    // Opening asked the server; nothing was sent.
    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(1);
    expect(api.postProblemReport).not.toHaveBeenCalled();
  });

  it("asks again each time the panel opens, so an address cleared meanwhile hides Send", async () => {
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    expect(
      screen.getByRole("button", { name: "Send to Super Admin" }),
    ).toBeInTheDocument();
    await openPanel(); // closes
    api.fetchProblemReportAvailability.mockResolvedValue({ available: false });

    await openPanel();

    expect(api.fetchProblemReportAvailability).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("button", { name: "Send to Super Admin" }),
    ).toBeNull();
  });

  it("sends nothing until it is pressed, and then posts the report that Copy for AI would copy, said as sent", async () => {
    const finish = pendingSend();
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(sendButton());

    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
    const body = api.postProblemReport.mock.calls[0][0] as {
      report: string;
      route: string;
      error_code: string | null;
      request_id: string | null;
    };
    expect(body.report).toMatch(/^## GoGoCash admin problem report\n/);
    expect(body.report).toContain("- Case: conflict");
    expect(body.report).toContain("- API error code: OFFER_CHANGED");
    expect(body.report).toContain(`- Request id: ${REF}`);
    expect(body.report).toContain(
      "It was sent by the admin who pressed Send to Super Admin.",
    );
    expect(body.report).not.toContain("only copied");
    expect(body.error_code).toBe("OFFER_CHANGED");
    expect(body.request_id).toBe(REF);
    expect(Object.keys(body).sort()).toEqual(
      ["error_code", "report", "request_id", "route"].sort(),
    );
    expect(writeText).not.toHaveBeenCalled();
    expect(navigator.sendBeacon).not.toHaveBeenCalled();
    await finish({ ok: true });
  });

  it("posts none of the planted personal data", async () => {
    render(
      <>
        <span data-personal>Somchai Jaidee</span>
        <ErrorLine error={conflict()} />
      </>,
    );
    api.postProblemReport.mockResolvedValueOnce({ ok: true, report_id: "r1" });
    await openPanel();

    await userEvent.click(sendButton());

    const { report } = api.postProblemReport.mock.calls[0][0] as {
      report: string;
    };
    for (const pattern of PLANTED) expect(report).not.toMatch(pattern);
    // What the API would check on its side: nothing left to refuse.
    expect(findProblemReportLeaks(report)).toEqual([]);
  });

  it("says Sending… while it runs, with the button still focused and not pressable twice", async () => {
    const finish = pendingSend();
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();

    await user.click(sendButton());

    const busy = screen.getByRole("button", { name: "Sending…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).not.toBeDisabled();
    expect(document.activeElement).toBe(busy);
    expect(screen.getByText("Sending to a Super Admin…")).toHaveAttribute(
      "role",
      "status",
    );
    await user.click(busy);
    await user.click(busy);
    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
    await finish({ ok: true });
  });

  it("says Sent to a Super Admin, keeps focus on the button, and does not send the same report twice", async () => {
    const finish = pendingSend();
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(sendButton());

    await finish({ ok: true });

    expect(screen.getByText("Sent to a Super Admin.")).toHaveAttribute(
      "role",
      "status",
    );
    const done = screen.getByRole("button", { name: "Send to Super Admin" });
    expect(done).toHaveAttribute("aria-disabled", "true");
    expect(document.activeElement).toBe(done);
    expect(document.activeElement).not.toBe(document.body);
    await user.click(done);
    expect(api.postProblemReport).toHaveBeenCalledTimes(1);
  });

  it("says Could not send with the server's words, the support code and the Ref of the failed call, and can be pressed again", async () => {
    api.postProblemReport.mockRejectedValueOnce(
      sendFailure(503, {
        code: "PROBLEM_REPORT_SEND_FAILED",
        message:
          "The report could not be sent. Nothing was sent. Try again later, or use Copy for AI.",
      }),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    // The direct API, not `setup()`: setup() installs its own clipboard stub
    // over the one this test reads.

    await userEvent.click(sendButton());

    expect(
      screen.getByText(
        "Could not send. The report could not be sent. Nothing was sent. Try again later, or use Copy for AI.",
      ),
    ).toHaveAttribute("role", "status");
    expect(
      screen.getByText("HTTP 503 · PROBLEM_REPORT_SEND_FAILED"),
    ).toBeInTheDocument();
    // The line's own Ref (the error being reported) stays, and the SEND's Ref
    // is a second one: the failed call's, which support finds in the log.
    expect(screen.getAllByText(`Ref: ${REF}`)).toHaveLength(1);
    expect(screen.getAllByText(`Ref: ${SEND_REF}`)).toHaveLength(1);
    const copyRef = screen
      .getAllByRole("button", { name: "Copy reference" })
      .find(
        (button) =>
          button.getAttribute("aria-describedby") ===
          screen.getByText(`Ref: ${SEND_REF}`).id,
      )!;
    expect(copyRef).toHaveAccessibleDescription(`Ref: ${SEND_REF}`);
    await userEvent.click(copyRef);
    expect(writeText).toHaveBeenCalledWith(SEND_REF);
    // Pressable again, focus not dropped to the page.
    const again = screen.getByRole("button", { name: "Send to Super Admin" });
    expect(again).not.toHaveAttribute("aria-disabled");
    expect(document.activeElement).not.toBe(document.body);

    api.postProblemReport.mockResolvedValueOnce({ ok: true, report_id: "r2" });
    await userEvent.click(again);

    expect(api.postProblemReport).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Sent to a Super Admin.")).toBeInTheDocument();
    expect(screen.queryByText(/Could not send/)).toBeNull();
    expect(screen.queryByText(`Ref: ${SEND_REF}`)).toBeNull();
    expect(
      screen.queryByText("HTTP 503 · PROBLEM_REPORT_SEND_FAILED"),
    ).toBeNull();
  });

  it("draws no Ref when the failed answer carried none, and never says nothing was sent when no answer came", async () => {
    api.postProblemReport.mockRejectedValueOnce(
      new AxiosError("timeout of 10000ms exceeded", "ECONNABORTED"),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(sendButton());

    const status = screen
      .getAllByRole("status")
      .find((node) => node.textContent?.startsWith("Could not send."));
    expect(status).toBeDefined();
    expect(status).toHaveTextContent("may have been sent");
    expect(status).not.toHaveTextContent("Nothing was sent");
    // Only the error line's own Ref (the error being reported) is drawn: the
    // failed send had none, so no second Ref and no second copy button.
    expect(screen.getAllByText(/^Ref:/)).toHaveLength(1);
    expect(screen.getAllByText(`Ref: ${REF}`)).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Copy reference" }),
    ).toHaveLength(1);
  });

  it("tells a refusal in the server's words", async () => {
    api.postProblemReport.mockRejectedValueOnce(
      sendFailure(429, {
        code: "PROBLEM_REPORT_DAILY_LIMIT",
        message: "50 problem reports were already sent. Nothing was sent.",
      }),
    );
    render(<ErrorLine error={conflict()} />);
    await openPanel();

    await userEvent.click(sendButton());

    expect(
      screen.getByText(
        "Could not send. 50 problem reports were already sent. Nothing was sent.",
      ),
    ).toBeInTheDocument();
  });

  it("forgets the send for a new error on the same line", async () => {
    api.postProblemReport.mockResolvedValue({ ok: true, report_id: "r1" });
    const { rerender } = render(<ErrorLine error={conflict()} />);
    await openPanel();
    await userEvent.click(sendButton());
    expect(screen.getByText("Sent to a Super Admin.")).toBeInTheDocument();

    // A new error object is a new line: its panel is closed again.
    rerender(<ErrorLine error={conflict()} />);
    expect(screen.queryByText("Sent to a Super Admin.")).toBeNull();
    await openPanel();

    expect(screen.queryByText("Sent to a Super Admin.")).toBeNull();
    const fresh = screen.getByRole("button", { name: "Send to Super Admin" });
    expect(fresh).not.toHaveAttribute("aria-disabled");
  });

  it("clears Copied when Send starts, and keeps both words when Copy follows a send", async () => {
    api.postProblemReport.mockResolvedValue({ ok: true, report_id: "r1" });
    render(<ErrorLine error={conflict()} />);
    await openPanel();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Copy for AI" }));
    expect(
      screen.getByText("Copied. Paste it into your AI chat."),
    ).toBeInTheDocument();

    await user.click(sendButton());
    expect(screen.queryByText(/Copied\./)).toBeNull();
    expect(screen.getByText("Sent to a Super Admin.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Copy for AI" }));
    const outcome = screen.getByText(
      "Sent to a Super Admin. Copied. Paste it into your AI chat.",
    );
    expect(outcome).toHaveAttribute("role", "status");
  });
});

describe("before the server has answered", () => {
  it("does not show Send to Super Admin until it says an address is set", async () => {
    let answer: (value: { available: boolean }) => void = () => {};
    api.fetchProblemReportAvailability.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    render(<ErrorLine error={conflict()} />);

    await openPanel();

    expect(
      screen.queryByRole("button", { name: "Send to Super Admin" }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy for AI" }),
    ).toBeInTheDocument();
    await act(async () => {
      answer({ available: true });
    });
    expect(
      screen.getByRole("button", { name: "Send to Super Admin" }),
    ).toBeInTheDocument();
  });
});

describe("when no address is set, or it cannot be read", () => {
  it.each([
    [
      "no address is set",
      () =>
        api.fetchProblemReportAvailability.mockResolvedValue({
          available: false,
        }),
    ],
    [
      "the server refuses the read",
      () =>
        api.fetchProblemReportAvailability.mockRejectedValue(
          sendFailure(403, { message: "No." }),
        ),
    ],
    [
      "the read gets no answer",
      () =>
        api.fetchProblemReportAvailability.mockRejectedValue(
          new AxiosError("Network Error", "ERR_NETWORK"),
        ),
    ],
  ])(
    "hides Send to Super Admin and leaves Copy for AI working when %s",
    async (_name, arrange) => {
      arrange();
      render(<ErrorLine error={conflict()} />);

      await openPanel();

      expect(
        screen.queryByRole("button", { name: "Send to Super Admin" }),
      ).toBeNull();
      expect(
        screen.getByText(
          "Copies a report for an AI to read, with personal data removed. Nothing is sent.",
        ),
      ).toBeInTheDocument();
      await userEvent.click(
        screen.getByRole("button", { name: "Copy for AI" }),
      );
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain(
        "This report was only copied: nothing was sent.",
      );
      expect(api.postProblemReport).not.toHaveBeenCalled();
    },
  );
});

describe("on a toast", () => {
  it("sends from the toast, says the outcome once in the toast's own status, and never closes the toast", async () => {
    const onDismiss = vi.fn();
    const toasts: StackToast[] = [
      {
        id: "save",
        tone: "error",
        subject: "Brand save",
        error: conflict(),
        op: "write",
      },
    ];
    api.postProblemReport.mockResolvedValueOnce({ ok: true, report_id: "r1" });
    render(<ToastStack toasts={toasts} onDismiss={onDismiss} />);
    const toast = document.querySelector<HTMLElement>("[data-toast]")!;
    await openPanel(toast);

    await userEvent.click(
      within(toast).getByRole("button", { name: "Send to Super Admin" }),
    );

    const body = api.postProblemReport.mock.calls[0][0] as { report: string };
    expect(body.report).toContain("- What failed: Brand save");
    const said = screen
      .getAllByRole("status")
      .filter((node) => node.textContent === "Sent to a Super Admin.");
    // One status says it; the copy drawn in the panel is hidden from readers.
    expect(said).toHaveLength(1);
    expect(toast).not.toContainElement(said[0]);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
