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

import ErrorLine from "./ErrorLine";
import { resetBuildShaForTests } from "./problemReport";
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
    const box = screen.getByRole("textbox", { name: "Problem report" });
    expect(box).toHaveAttribute("readonly");
    expect((box as HTMLTextAreaElement).value).toContain("- Case: conflict");
    expect(document.activeElement).toBe(box);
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
