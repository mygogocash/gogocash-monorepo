// @vitest-environment happy-dom
/**
 * "Report this problem" on the error kit's line and toast (#5710 E3): it
 * offers Copy for AI, which copies a redacted report to the clipboard and
 * sends nothing anywhere. The redaction test plants a name, a phone, an
 * email, a member id and a token in the page, the network log and the
 * console, and none of them reaches the copy.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import axios, { AxiosError, type AxiosAdapter } from "axios";
import { SessionContext } from "next-auth/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  attachCallLog,
  clearProblemLog,
  installConsoleErrorLog,
} from "@/lib/diagnostics/problemLog";

import DetailPanel from "./DetailPanel";
import Dialog from "./Dialog";
import ErrorLine from "./ErrorLine";
import {
  fetchProblemReportAvailability,
  postProblemReport,
} from "@/lib/problemReportsApi";

import { resetBuildShaForTests } from "./problemReport";
import { resetProblemReportSendForTests } from "./problemReportSend";
import ReportProblem from "./ReportProblem";
import ToastStack, { type StackToast } from "./ToastStack";
import { describeError } from "./errorCases";

const NAME = "Somchai Jaidee";
const PHONE = "0812345678";
const EMAIL = "somchai.j@example.com";
const MEMBER_ID = "66f1c2a9e4b07d3a1c5e8f20";
/**
 * A made-up JWT ({"alg":"HS256"}, {"sub":"66f1…"}, "signature-value-123"),
 * built from its parts so the secret scanner does not read it as a real one.
 */
const TOKEN = [
  btoa(JSON.stringify({ alg: "HS256" })).replace(/=+$/, ""),
  btoa(JSON.stringify({ sub: MEMBER_ID })).replace(/=+$/, ""),
  btoa("signature-value-123").replace(/=+$/, ""),
].join(".");

/** Every way a planted value could show up in the copy. */
const PLANTED: RegExp[] = [
  /somchai/i,
  /jaidee/i,
  /0812345678/,
  /081-234-5678/,
  /example\.com/,
  new RegExp(MEMBER_ID),
  /eyJhbGci/,
  /c2lnbmF0dXJl/,
  /admin-nok/i,
  /nok@gogocash/i,
];

const conflict = {
  status: 409,
  data: {
    statusCode: 409,
    message: "Someone else saved this brand.",
    code: "OFFER_CHANGED",
  },
  headers: {},
};

let writeText: ReturnType<typeof vi.fn>;
let uninstallConsole: (() => void) | null = null;

function stubBrowser(clipboard: "works" | "refused" = "works") {
  writeText =
    clipboard === "works"
      ? vi.fn(async () => {})
      : vi.fn(async () => {
          throw new DOMException("Write permission denied.", "NotAllowedError");
        });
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
}

function copiedText(): string {
  expect(writeText).toHaveBeenCalledTimes(1);
  return writeText.mock.calls[0][0] as string;
}

async function openAndCopy(scope: HTMLElement = document.body) {
  await act(async () => {
    fireEvent.click(
      within(scope).getByRole("button", { name: "Report this problem" }),
    );
  });
  await act(async () => {
    fireEvent.click(within(scope).getByRole("button", { name: "Copy for AI" }));
  });
}

function withSession(children: ReactNode) {
  const value = {
    data: {
      expires: "2099-01-01T00:00:00.000Z",
      user: {
        id: "665f0c0ffee0000000000c01",
        name: "Admin-Nok Srisuk",
        email: "nok@gogocash.co",
        apiRole: "superadmin",
        role: "super_admin",
        scope: { kind: "country" as const, countryCodes: ["TH"] },
      },
    },
    status: "authenticated" as const,
    update: async () => null,
  };
  return (
    <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
  );
}

beforeEach(() => {
  clearProblemLog();
  resetBuildShaForTests();
  resetProblemReportSendForTests();
  stubBrowser();
});

afterEach(() => {
  cleanup();
  uninstallConsole?.();
  uninstallConsole = null;
  document.body.innerHTML = "";
  document.documentElement.classList.remove("dark");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Report this problem on the error line", () => {
  it("is a closed disclosure until pressed, then offers Copy for AI and says nothing is sent", async () => {
    render(<ErrorLine error={conflict} onReload={() => {}} />);
    const toggle = screen.getByRole("button", { name: "Report this problem" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // A text button whose target is 36px high, like the kit's boxed controls.
    expect(toggle).toHaveClass("min-h-9");
    expect(screen.queryByRole("button", { name: "Copy for AI" })).toBeNull();

    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const panel = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    );
    expect(panel).not.toBeNull();
    expect(
      within(panel as HTMLElement).getByRole("button", { name: "Copy for AI" }),
    ).toHaveClass("h-9");
    expect(panel).toHaveTextContent(
      "Copies a report for an AI to read, with personal data removed. Nothing is sent.",
    );
    // The toggle is not inside the alert, so the alert's words stay the case's.
    expect(screen.getByRole("alert")).not.toContainElement(toggle);
  });

  it("copies the report for this error and says so in a status", async () => {
    document.documentElement.classList.add("dark");
    render(<ErrorLine error={conflict} onReload={() => {}} />);
    await openAndCopy();
    const text = copiedText();
    expect(text).toMatch(/^## GoGoCash admin problem report\n/);
    expect(text).toContain("- Case: conflict");
    expect(text).toContain(
      "- Words shown: Someone changed it since you opened it.",
    );
    expect(text).toContain("- Support code: HTTP 409 · OFFER_CHANGED");
    expect(text).toContain("- HTTP status: 409");
    expect(text).toContain("- API error code: OFFER_CHANGED");
    expect(text).toContain("- Admin build: 54454f3e1afd");
    expect(text).toContain("- Browser: Chrome 142 on macOS");
    expect(text).toContain("- Theme: dark");
    expect(text).toMatch(/- Viewport: \d+ × \d+/);
    expect(
      screen.getByText("Copied. Paste it into your AI chat."),
    ).toHaveAttribute("role", "status");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("reads the role and scope kind from the session, never the admin's own name, email or id", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstallConsole = installConsoleErrorLog();
    console.error("Signed in as Admin-Nok Srisuk <nok@gogocash.co>");
    render(withSession(<ErrorLine error={conflict} />));
    await openAndCopy();
    const text = copiedText();
    expect(text).toContain("- Admin role: superadmin");
    // The kind only: never the markets it holds.
    expect(text).toContain("- Scope kind: country\n");
    expect(text).not.toMatch(/srisuk|nok@gogocash|665f0c0ffee0000000000c01/i);
  });

  it("shows the report to copy by hand when the browser refuses the clipboard", async () => {
    stubBrowser("refused");
    render(<ErrorLine error={conflict} />);
    await openAndCopy();
    expect(
      screen.getByText("Could not copy. Select the report below and copy it."),
    ).toHaveAttribute("role", "status");
    const box = screen.getByRole("textbox", {
      name: "Problem report",
    }) as HTMLTextAreaElement;
    expect(box).toHaveAttribute("readonly");
    expect(box.value).toContain("- Case: conflict");
    expect(document.activeElement).toBe(box);
    // Focused and selected: one Ctrl+C copies the whole report.
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(box.value.length);
  });

  it("closes on Escape and gives focus back to the toggle", async () => {
    render(<ErrorLine error={conflict} />);
    const toggle = screen.getByRole("button", { name: "Report this problem" });
    await act(async () => {
      fireEvent.click(toggle);
    });
    const copy = screen.getByRole("button", { name: "Copy for AI" });
    copy.focus();
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Copy for AI" })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it("inside a Dialog, Escape in the open panel closes only the panel; with the panel closed it closes the dialog", async () => {
    const onClose = vi.fn();
    render(
      <Dialog title="Edit brand" closeLabel="Close" onClose={onClose}>
        <ErrorLine error={conflict} />
      </Dialog>,
    );
    const toggle = screen.getByRole("button", { name: "Report this problem" });
    await act(async () => {
      fireEvent.click(toggle);
    });
    const copy = screen.getByRole("button", { name: "Copy for AI" });
    copy.focus();
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(toggle);

    // The panel is shut, so the next Escape is the dialog's.
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("inside a DetailPanel, Escape in the open panel closes only the panel; with the panel closed it closes the side panel", async () => {
    const onClose = vi.fn();
    render(
      <DetailPanel open title="Member" onClose={onClose}>
        <ErrorLine error={conflict} />
      </DetailPanel>,
    );
    const toggle = screen.getByRole("button", { name: "Report this problem" });
    await act(async () => {
      fireEvent.click(toggle);
    });
    const copy = screen.getByRole("button", { name: "Copy for AI" });
    copy.focus();
    fireEvent.keyDown(copy, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(toggle);

    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("lists the calls as they were when the error came, so later refetches do not push the failing call out", async () => {
    const failing = axios.create({
      baseURL: "/api/backend",
      adapter: (async (config) => {
        throw new AxiosError(
          "Request failed",
          "ERR_BAD_REQUEST",
          config,
          {},
          {
            data: {},
            status: 409,
            statusText: "",
            headers: {},
            config,
          },
        );
      }) as AxiosAdapter,
    });
    attachCallLog(failing);
    const error = await failing
      .patch("/admin/brands/66f1c2a9e4b07d3a1c5e8f20")
      .catch((rejected: unknown) => rejected);
    render(<ErrorLine error={error} />);

    const refetch = axios.create({
      baseURL: "/api/backend",
      adapter: (async (config) => ({
        data: {},
        status: 200,
        statusText: "",
        headers: {},
        config,
      })) as AxiosAdapter,
    });
    attachCallLog(refetch);
    for (let i = 0; i < 6; i += 1) await refetch.get("/admin/brands");

    await openAndCopy();
    const text = copiedText();
    expect(text).toMatch(
      /- The failing call: \S+ PATCH \/admin\/brands\/:id → 409/,
    );
    expect(text).toMatch(
      /### Last 1 API calls \(oldest first\)\n1\. \S+ PATCH \/admin\/brands\/:id → 409/,
    );
  });

  it("forgets 'Copied' when a new error arrives in the same place (a toast replaced under its id)", async () => {
    const shown = describeError(conflict);
    const { rerender } = render(
      <ReportProblem error={conflict} shown={shown} />,
    );
    await openAndCopy();
    expect(
      screen.getByText("Copied. Paste it into your AI chat."),
    ).toBeInTheDocument();
    const next = { ...conflict, status: 404, data: { statusCode: 404 } };
    rerender(<ReportProblem error={next} shown={describeError(next)} />);
    // The panel stays open, so focus inside it stays; only the outcome goes.
    expect(
      screen.getByRole("button", { name: "Copy for AI" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Copied. Paste it into your AI chat."),
    ).toBeNull();
  });

  it("is on a refusal and on a wait line too", async () => {
    const { rerender } = render(
      <ErrorLine
        error={{
          status: 403,
          data: { message: "Only head office." },
          headers: {},
        }}
      />,
    );
    await openAndCopy();
    expect(copiedText()).toContain("- Case: refused");
    writeText.mockClear();

    rerender(
      <ErrorLine
        error={{ status: 429, data: {}, headers: { "retry-after": "20" } }}
        onRetry={() => {}}
      />,
    );
    await openAndCopy();
    expect(copiedText()).toContain("- Case: rateLimited");
  });
});

describe("Report this problem with the Ref row (#5710 E2 and E3 together)", () => {
  const REF = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";
  /** `apiClient`'s Error: the response's headers are gone, its id kept as `requestId`. */
  const failed = () =>
    Object.assign(new Error("Internal server error"), {
      status: 500,
      requestId: REF,
    });

  it("on a line, the report's Request id is the Ref the line shows, and both controls are there", async () => {
    render(<ErrorLine error={failed()} onRetry={() => {}} />);
    expect(screen.getByText(`Ref: ${REF}`)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy reference" }),
    ).toHaveAccessibleDescription(`Ref: ${REF}`);
    await openAndCopy();
    expect(copiedText()).toContain(`- Request id: ${REF}`);
  });

  it("on a toast, the report carries the same Ref, and neither control closes the toast", async () => {
    const onDismiss = vi.fn();
    const toasts: StackToast[] = [
      {
        id: "save",
        tone: "error",
        subject: "Brand save",
        error: failed(),
        op: "write",
      },
    ];
    render(<ToastStack toasts={toasts} onDismiss={onDismiss} />);
    const toast = document.querySelector<HTMLElement>("[data-toast]");
    expect(toast).not.toBeNull();
    expect(
      within(toast as HTMLElement).getByRole("button", {
        name: "Copy reference",
      }),
    ).toHaveAccessibleDescription(`Ref: ${REF}`);
    await openAndCopy(toast as HTMLElement);
    expect(copiedText()).toContain(`- Request id: ${REF}`);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("Report this problem on a toast", () => {
  it("copies the toast's error with what failed, and never closes the toast", async () => {
    const onDismiss = vi.fn();
    const toasts: StackToast[] = [
      {
        id: "refresh",
        tone: "error",
        subject: "Brands list refresh",
        error: {
          status: 500,
          data: { statusCode: 500, message: "Internal server error" },
          headers: {},
        },
        op: "read",
      },
    ];
    render(<ToastStack toasts={toasts} onDismiss={onDismiss} />);
    const toast = document.querySelector<HTMLElement>("[data-toast]");
    expect(toast).not.toBeNull();
    await openAndCopy(toast as HTMLElement);
    const text = copiedText();
    expect(text).toContain("- What failed: Brands list refresh");
    expect(text).toContain("- Action: read");
    expect(text).toContain("- Case: server");
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("keeps the panel out of the stack's live regions and says the outcome in a status of its own, outside them", async () => {
    stubBrowser("refused");
    const toasts: StackToast[] = [
      {
        id: "save",
        tone: "error",
        subject: "Brand save",
        error: conflict,
        op: "write",
      },
    ];
    render(<ToastStack toasts={toasts} onDismiss={() => {}} />);
    const toast = document.querySelector<HTMLElement>("[data-toast]");
    await openAndCopy(toast as HTMLElement);
    // The panel (its caption, the outcome and the 40-line report) is never
    // read as part of the alert.
    const alert = screen.getByRole("alert");
    const panelRoot = within(alert)
      .getByRole("button", { name: "Report this problem" })
      .closest("[aria-live]");
    expect(panelRoot).toHaveAttribute("aria-live", "off");
    expect(alert.querySelector('[role="status"]')).toBeNull();
    expect(alert.querySelector('[role="alert"]')).toBeNull();
    // The outcome is said once, in a status outside every live region.
    const outcome = screen
      .getAllByRole("status")
      .find((node) =>
        node.textContent?.includes(
          "Could not copy. Select the report below and copy it.",
        ),
      );
    expect(outcome).toBeDefined();
    expect(outcome?.closest('[role="alert"]')).toBeNull();
    expect(outcome?.parentElement?.closest('[role="status"]')).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Problem report" }),
    );
  });
});

describe("Report this problem on a wait line", () => {
  it("is not nested in the line's status region: the outcome is said outside it", async () => {
    // Focus stays on a control, so the wait goes into the status region.
    const { rerender } = render(<button type="button">Save</button>);
    screen.getByRole("button", { name: "Save" }).focus();
    rerender(
      <>
        <button type="button">Save</button>
        <ErrorLine
          error={{ status: 429, data: {}, headers: { "retry-after": "20" } }}
          onRetry={() => {}}
        />
      </>,
    );
    await openAndCopy();
    const region = screen
      .getAllByRole("status")
      .find((node) => node.textContent?.includes("Report this problem"));
    expect(region).toBeDefined();
    expect(region?.querySelector('[role="status"]')).toBeNull();
    const panelRoot = within(region as HTMLElement)
      .getByRole("button", { name: "Report this problem" })
      .closest("[aria-live]");
    expect(panelRoot).toHaveAttribute("aria-live", "off");
    const outcome = screen
      .getAllByRole("status")
      .find(
        (node) => node.textContent === "Copied. Paste it into your AI chat.",
      );
    expect(outcome).toBeDefined();
    expect(region).not.toContainElement(outcome as HTMLElement);
  });
});

describe("Copy for AI: redaction and nothing sent", () => {
  /** A real axios instance with the call log attached, answering from a stub adapter. */
  function plantedApi() {
    const adapter: AxiosAdapter = async (config) => {
      const response = {
        data: { message: `${NAME} ${EMAIL} ${PHONE}` },
        status: 409,
        statusText: "",
        headers: { "set-cookie": [`session=${TOKEN}`] },
        config,
        request: {},
      };
      throw new AxiosError(
        "Request failed with status code 409",
        "ERR_BAD_REQUEST",
        config,
        {},
        response,
      );
    };
    const api = axios.create({ baseURL: "/api/backend", adapter });
    attachCallLog(api);
    return api;
  }

  it("plants a name, phone, email, member id and token in the page, the network log and the console: none reaches the copy", async () => {
    // The page: a member panel that marks its personal data.
    document.body.innerHTML = `
      <section>
        <h2 data-personal>${NAME}</h2>
        <p data-personal>081-234-5678</p>
        <p data-personal>${EMAIL}</p>
        <code>${MEMBER_ID}</code>
      </section>`;
    window.history.replaceState(
      null,
      "",
      `/members/${MEMBER_ID}?phone=${PHONE}&email=${encodeURIComponent(EMAIL)}`,
    );

    // The network log: ids in the path, values in the query, a token header and a body.
    const api = plantedApi();
    await expect(
      api.patch(
        `/admin/members/${MEMBER_ID}/profile`,
        { name: NAME, phone: PHONE, email: EMAIL },
        {
          params: { phone: PHONE, email: EMAIL, name: NAME },
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      ),
    ).rejects.toBeTruthy();
    await expect(
      api.get(`/admin/lookup/${encodeURIComponent(NAME)}`),
    ).rejects.toBeTruthy();

    // The console.
    vi.spyOn(console, "error").mockImplementation(() => {});
    uninstallConsole = installConsoleErrorLog();
    console.error(
      `Save failed for ${NAME} (${PHONE}, ${EMAIL}) member ${MEMBER_ID} token ${TOKEN}`,
    );
    console.error(new Error(`Bearer ${TOKEN} rejected for jaidee`));
    console.error("member", { name: NAME, phone: PHONE });

    // The error itself carries them too, in the server's words.
    const refusal = {
      status: 403,
      data: {
        statusCode: 403,
        message: `${NAME} (${EMAIL}, ${PHONE}, ${MEMBER_ID}) is outside your markets. Token ${TOKEN}`,
      },
      headers: {},
    };
    const holder = document.createElement("div");
    document.body.appendChild(holder);
    render(withSession(<ErrorLine error={refusal} />), { container: holder });
    await openAndCopy(holder);

    const text = copiedText();
    for (const planted of PLANTED) expect(text).not.toMatch(planted);
    // What support needs is still there.
    expect(text).toContain("- Case: refused");
    expect(text).toContain("- HTTP status: 403");
    expect(text).toContain("- Page: /members/:id?phone=…&email=…");
    expect(text).toContain(
      "PATCH /admin/members/:id/profile?phone=…&email=…&name=… → 409",
    );
    expect(text).toContain("GET /admin/lookup/:id → 409");
    expect(text).toContain("Save failed for [personal] ([number], [email])");
    expect(text).toContain("member [object]");
  });

  it("sends nothing: no beacon, no request, only a read of the admin's own build manifest", async () => {
    const opened = vi.spyOn(XMLHttpRequest.prototype, "open");
    vi.mocked(fetchProblemReportAvailability).mockClear();
    render(<ErrorLine error={conflict} />);
    await openAndCopy();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(navigator.sendBeacon).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
    const fetchMock = vi.mocked(fetch);
    for (const [url, init] of fetchMock.mock.calls) {
      expect(url).toBe("/env-manifest.json");
      expect(init).toEqual({ method: "GET", credentials: "same-origin" });
    }
    // E7: opening the panel also asks whether Send to Super Admin is offered,
    // a read with no data in it. It goes through `fetchProblemReportAvailability`,
    // which `vitest.setup.ts` stubs, so no request is made here (the `opened`
    // check above is what pins that the stub is in place). Copy for AI sends
    // no report.
    expect(fetchProblemReportAvailability).toHaveBeenCalledTimes(1);
    expect(postProblemReport).not.toHaveBeenCalled();
  });
});

describe("ReportProblem alone", () => {
  it("builds from the case it is handed, so a toast's offline stays offline", async () => {
    const error = new Error("Network Error");
    const shown = describeError(error, { online: false });
    render(<ReportProblem error={error} shown={shown} op="write" />);
    await openAndCopy();
    expect(copiedText()).toContain("- Case: offline");
  });
});
