// @vitest-environment happy-dom
/**
 * The error kit's inline line (#5710 E1): what the page's own action came
 * back with, drawn under it. One render test per case of the card's table:
 * its role, its words with the support code underneath, what it offers, and
 * where focus lands.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useRef, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ErrorLine from "./ErrorLine";
import { EmptyAnswerError, requestKey, settleRequestKey } from "./errorCases";

const envelope = (statusCode: number, message: string, extra = {}) => ({
  statusCode,
  message,
  ...extra,
});

/** The admin client's rejection: the response itself. */
const answer = (
  status: number,
  data: unknown = "",
  headers: Record<string, string> = {},
) => ({ status, data, headers });

/** The buttons the case offers: "Report this problem" is on every line (#5710 E3). */
const caseButtons = () =>
  screen
    .getAllByRole("button")
    .map((b) => b.textContent)
    .filter((name) => name !== "Report this problem");

const holders: HTMLElement[] = [];

/** Focus stays on a control elsewhere on the page, so a wait line takes none. */
function holdFocus() {
  const holder = document.createElement("button");
  holder.textContent = "Elsewhere";
  document.body.appendChild(holder);
  holder.focus();
  holders.push(holder);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { ...navigator, onLine: true });
});

afterEach(() => {
  cleanup();
  for (const holder of holders.splice(0)) holder.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ErrorLine: one line per case", () => {
  it("no error > draws nothing", () => {
    const { container } = render(<ErrorLine error={null} />);
    expect(container.textContent).toBe("");
  });

  it("server 5xx refused before writing > 'Not done. Nothing was saved.' as an alert, the code underneath, and Try again", () => {
    const onRetry = vi.fn();
    render(
      <ErrorLine
        error={answer(503, {
          message: "Giving rewards from a list is switched off.",
          code: "REWARD_BATCH_DISABLED",
        })}
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Not done. Nothing was saved.");
    expect(alert).toHaveTextContent(
      "Giving rewards from a list is switched off.",
    );
    expect(alert).toHaveTextContent("HTTP 503 · REWARD_BATCH_DISABLED");
    expect(screen.getByText("Not done. Nothing was saved.")).toHaveClass(
      "text-ggc-danger",
    );
    expect(screen.getByText("HTTP 503 · REWARD_BATCH_DISABLED")).toHaveClass(
      "text-ggc-caption",
      "text-ggc-ink-faint",
      "font-ggc-mono",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("any other 5xx on a write > it may have been saved, Check first, then Try again: never 'Nothing was saved'", () => {
    const onCheck = vi.fn();
    render(
      <ErrorLine
        error={answer(
          500,
          envelope(500, "Media write committed without an owner result"),
        )}
        onCheck={onCheck}
        onRetry={() => {}}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alert).toHaveTextContent(
      "Media write committed without an owner result. Check whether it was saved before you try again.",
    );
    expect(alert).toHaveTextContent("HTTP 500");
    expect(alert).not.toHaveTextContent(/nothing was saved/i);
    const buttons = caseButtons();
    expect(buttons).toEqual(["Check if it was saved", "Try again"]);
    fireEvent.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "IN_FLIGHT",
      "This media write is still running. Refresh in a moment to see the result.",
    ],
    [
      "OPERATION_IN_PROGRESS",
      "This change is still running. Refresh in a moment to see the result.",
    ],
  ])(
    "a 409 %s (the request still running) > still running in the server's words, Check and Try again, no Reload",
    (code, words) => {
      render(
        <ErrorLine
          error={answer(409, envelope(409, words, { code }))}
          onCheck={() => {}}
          onRetry={() => {}}
          onReload={() => {}}
        />,
      );
      expect(screen.getByRole("alert")).toHaveTextContent(
        `It is still running.${words}HTTP 409 · ${code}`,
      );
      expect(screen.getByRole("alert")).not.toHaveTextContent(
        "Someone changed it",
      );
      const buttons = caseButtons();
      expect(buttons).toEqual(["Check if it was saved", "Try again"]);
    },
  );

  it("a 409 REQUEST_ALREADY_SAVED > 'It was already saved.', Check only: Try again would only meet the same answer (#5710 round 3)", () => {
    const words =
      "This media write was already saved, but its record could not be read back. Reload to see it.";
    const onCheck = vi.fn();
    render(
      <ErrorLine
        error={answer(
          409,
          envelope(409, words, { code: "REQUEST_ALREADY_SAVED" }),
        )}
        onCheck={onCheck}
        onRetry={() => {}}
        onReload={() => {}}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      `It was already saved.${words}HTTP 409 · REQUEST_ALREADY_SAVED`,
    );
    const buttons = caseButtons();
    expect(buttons).toEqual(["Check if it was saved"]);
    fireEvent.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );
    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  it("a read that hit a 409 REQUEST_ALREADY_SAVED > could not load yet, and Try again reads again", () => {
    render(
      <ErrorLine
        op="read"
        error={answer(
          409,
          envelope(409, "Saved.", { code: "REQUEST_ALREADY_SAVED" }),
        )}
        onRetry={() => {}}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load yet. The server is still working on it.",
    );
    const buttons = caseButtons();
    expect(buttons).toEqual(["Try again"]);
  });

  it("a refusal made before writing after an earlier try got no answer (scope) > 'Not done this time', Check and Try again", () => {
    const scope = "test:line:give";
    requestKey(scope);
    settleRequestKey(scope, new EmptyAnswerError());
    render(
      <ErrorLine
        error={answer(
          503,
          envelope(503, "Giving rewards from a list is switched off.", {
            code: "REWARD_BATCH_DISABLED",
          }),
        )}
        scope={scope}
        onCheck={() => {}}
        onRetry={() => {}}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not done this time. An earlier try may have been saved.",
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      /nothing was saved/i,
    );
    const buttons = caseButtons();
    expect(buttons).toEqual(["Check if it was saved", "Try again"]);
    settleRequestKey(scope);
  });

  it("a 409 for the same request still running, legacy words > never someone else's change", () => {
    render(
      <ErrorLine
        error={answer(
          409,
          envelope(409, "This media write is already in progress", {
            code: "IN_FLIGHT",
          }),
        )}
        onCheck={() => {}}
        onRetry={() => {}}
        onReload={() => {}}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("It is still running.");
    expect(screen.getByRole("alert")).not.toHaveTextContent(
      "Someone changed it",
    );
    const buttons = caseButtons();
    expect(buttons).toEqual(["Check if it was saved", "Try again"]);
  });

  it("refused 403 > the server's words in the grey refusal line, and no Try again even when the page offers one", () => {
    render(
      <ErrorLine
        error={answer(403, envelope(403, "Only Super Admins can pay out."))}
        onRetry={() => {}}
        onReload={() => {}}
      />,
    );
    const line = screen.getByRole("alert");
    expect(line).toHaveTextContent("Only Super Admins can pay out.");
    expect(line).toHaveClass("text-ggc-ink-muted");
    expect(line).not.toHaveClass("text-ggc-danger");
    expect(screen.getByText("HTTP 403")).toBeInTheDocument();
    // Only the report: nothing that acts on the refusal.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Report this problem",
    ]);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("not found 404 > moved or removed, and Back to the list", () => {
    render(
      <ErrorLine
        error={answer(404, envelope(404, "Offer not found"))}
        listHref="/brands"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "It was moved or removed.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Offer not found");
    expect(
      screen.getByRole("link", { name: "Back to the list" }),
    ).toHaveAttribute("href", "/brands");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("conflict 409 > someone changed it, Reload, and no Try again", () => {
    const onReload = vi.fn();
    render(
      <ErrorLine
        error={answer(409, "")}
        onReload={onReload}
        onRetry={() => {}}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Someone changed it since you opened it.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Reload to see the change, then decide.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("no answer > 'It may have been saved.', Check first, then Try again", () => {
    const onCheck = vi.fn();
    const onRetry = vi.fn();
    render(
      <ErrorLine
        error={new EmptyAnswerError()}
        onCheck={onCheck}
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      "No answer came back. It may have been saved.",
    );
    expect(alert).toHaveTextContent("No answer · empty reply");
    const buttons = caseButtons();
    expect(buttons).toEqual(["Check if it was saved", "Try again"]);
    fireEvent.click(
      screen.getByRole("button", { name: "Check if it was saved" }),
    );
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("validation 400 > the field and the server's words, and focus moves to that field", () => {
    function Form() {
      const nickname = useRef<HTMLInputElement>(null);
      const [error, setError] = useState<unknown>(null);
      return (
        <>
          <input ref={nickname} aria-label="Nickname" />
          <button
            type="button"
            onClick={() =>
              setError(
                answer(
                  400,
                  envelope(
                    400,
                    "nickname must be shorter than or equal to 40 characters",
                  ),
                ),
              )
            }
          >
            Save
          </button>
          <ErrorLine
            error={error}
            fields={{ nickname: "Nickname" }}
            onFixField={(field) => {
              if (field === "nickname") nickname.current?.focus();
            }}
            onRetry={() => {}}
          />
        </>
      );
    }
    render(<Form />);
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Not done: Nickname needs a fix.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "nickname must be shorter than or equal to 40 characters",
    );
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Nickname" }),
    );
    // Fix and send again with the page's own button: no Try again here.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("session expired > sign in again in a new tab, the draft stays", () => {
    window.history.replaceState(null, "", "/brands/o1/edit?tab=fees");
    const onRetry = vi.fn();
    render(<ErrorLine error={answer(401, "")} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Your session ended.");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Sign in again. Your draft stays on this page.",
    );
    const signIn = screen.getByRole("link", {
      name: "Sign in (opens a new tab)",
    });
    expect(signIn).toHaveAttribute(
      "href",
      `/signin?callbackUrl=${encodeURIComponent("/brands/o1/edit?tab=fees")}`,
    );
    expect(signIn).toHaveAttribute("target", "_blank");
    expect(signIn.getAttribute("rel")).toContain("noopener");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("session expired drawn on the server first > hydrates with no mismatch and the link carries this page", async () => {
    window.history.replaceState(null, "", "/members/m1?tab=wallet");
    const line = <ErrorLine error={answer(401, "")} />;
    const container = document.createElement("div");
    document.body.appendChild(container);
    // The server has no window: draw the HTML as the server would.
    vi.stubGlobal("window", undefined);
    let html = "";
    try {
      html = renderToString(line);
    } finally {
      vi.unstubAllGlobals();
      vi.stubGlobal("navigator", { ...navigator, onLine: true });
    }
    container.innerHTML = html;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const root = await act(async () => hydrateRoot(container, line));
    const mismatch = logged.mock.calls.filter((call) =>
      String(call[0]).includes("hydrat"),
    );
    expect(mismatch).toEqual([]);
    expect(container.querySelector("a")?.getAttribute("href")).toBe(
      `/signin?callbackUrl=${encodeURIComponent("/members/m1?tab=wallet")}`,
    );
    act(() => root.unmount());
    container.remove();
  });

  it("rate limited 429 > a status that counts down and tries again on its own, once", () => {
    const onRetry = vi.fn();
    holdFocus();
    render(
      <ErrorLine
        error={answer(
          429,
          envelope(429, "Slow down", { code: "RATE_LIMITED" }),
          {
            "retry-after": "3",
          },
        )}
        onRetry={onRetry}
      />,
    );
    const status = screen.getByRole("status");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(status).toHaveTextContent("Too many requests right now.");
    expect(status).toHaveTextContent("HTTP 429 · RATE_LIMITED");
    expect(screen.getByText("Trying again in 3 s")).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    // Read once, not every second.
    expect(status).toHaveTextContent("It tries again on its own in 3 seconds.");
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText("Trying again in 2 s")).toBeInTheDocument();
    expect(status).toHaveTextContent("It tries again on its own in 3 seconds.");
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(onRetry).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("rate limited with no retry offered > counts down, then says the admin can try again", () => {
    render(<ErrorLine error={answer(429, "", { "retry-after": "2" })} />);
    expect(screen.getByText("You can try again in 2 s")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText("You can try again now.")).toBeInTheDocument();
  });

  it("offline > a status, and the retry runs once when the browser is back online", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const onRetry = vi.fn();
    holdFocus();
    render(
      <ErrorLine
        error={new Error("Couldn't reach the server.")}
        onRetry={onRetry}
      />,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("You are offline.");
    expect(status).toHaveTextContent(
      "It tries again when you are back online.",
    );
    expect(status).toHaveTextContent("Offline");
    expect(onRetry).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("online"));
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offline with no retry offered > tells the admin to try again, never that it tries on its own", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    holdFocus();
    render(<ErrorLine error={new Error("Couldn't reach the server.")} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("You are offline.");
    expect(status).toHaveTextContent("Try again when you are back online.");
    expect(status).not.toHaveTextContent("It tries again");
  });

  it("offline, then the browser says online before its event > the line is not read again into another case", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const error = new Error("Couldn't reach the server.");
    function Page() {
      const [n, setN] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setN(n + 1)}>
            Render {n}
          </button>
          <ErrorLine error={error} onRetry={() => {}} />
        </>
      );
    }
    holdFocus();
    render(<Page />);
    const status = screen.getByRole("status");
    vi.stubGlobal("navigator", { ...navigator, onLine: true });
    fireEvent.click(screen.getByRole("button", { name: /Render/ }));
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("You are offline.");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("every case keeps its code under the words, and none reads a generic line", () => {
    const errors: unknown[] = [
      answer(400, ""),
      answer(403, ""),
      answer(404, ""),
      answer(409, ""),
      answer(429, ""),
      answer(500, envelope(500, "Internal server error")),
      new EmptyAnswerError(),
      answer(401, ""),
    ];
    for (const error of errors) {
      const { container, unmount } = render(<ErrorLine error={error} />);
      expect(container.textContent).not.toMatch(/something went wrong/i);
      expect(container.querySelector(".font-ggc-mono")?.textContent).toMatch(
        /^(HTTP \d{3}|No answer)/,
      );
      unmount();
    }
  });
});

describe("ErrorLine: focus", () => {
  it("the pressed button is gone (focus fell to the body) > the line takes focus", () => {
    render(
      <ErrorLine error={answer(500, envelope(500, "Internal server error"))} />,
    );
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });

  it("focus is still on a control > the line does not take it", () => {
    function Page() {
      const [error, setError] = useState<unknown>(null);
      return (
        <>
          <button type="button" onClick={() => setError(answer(409, ""))}>
            Save
          </button>
          <ErrorLine error={error} onReload={() => {}} />
        </>
      );
    }
    render(<Page />);
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(document.activeElement).toBe(save);
  });

  it("a validation whose field the page does not draw > the line takes focus when the body has it", () => {
    render(
      <ErrorLine
        error={answer(400, envelope(400, "email must be an email"))}
        fields={{ nickname: "Nickname" }}
        onFixField={() => {}}
      />,
    );
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });

  it("a refusal > the refusal line takes focus when the body has it", () => {
    render(<ErrorLine error={answer(403, "")} />);
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });
});

describe("ErrorLine: a wait's status region is on the page before the wait (LESSONS: status region)", () => {
  const RATE_LIMITED = () => answer(429, "", { "retry-after": "5" });

  /** A page whose Save stays on the page (or leaves it, with `removes`). */
  function Page({
    make,
    removes = false,
  }: {
    make: () => unknown;
    removes?: boolean;
  }) {
    const [error, setError] = useState<unknown>(null);
    return (
      <>
        {removes && error ? null : (
          <button type="button" onClick={() => setError(make())}>
            Save
          </button>
        )}
        <button type="button" onClick={() => setError(make())}>
          Send without focus
        </button>
        <ErrorLine error={error} onRetry={() => {}} />
      </>
    );
  }

  it("no error > an empty status region is already on the page, screen-reader-only and never hidden", () => {
    render(<ErrorLine error={null} />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    expect(region).toHaveClass("sr-only");
    expect(region.hidden).toBe(false);
    expect(region.getAttribute("aria-hidden")).toBeNull();
  });

  it.each([
    ["a rate limit", RATE_LIMITED, "Too many requests right now."],
    [
      "being offline",
      () => {
        vi.stubGlobal("navigator", { ...navigator, onLine: false });
        return new Error("Couldn't reach the server.");
      },
      "You are offline.",
    ],
  ])(
    "%s while focus stays on Save > the line goes into the region that was there before, with no role of its own, and focus stays",
    (_label, make, words) => {
      render(<Page make={make} />);
      const before = screen.getByRole("status");
      const save = screen.getByRole("button", { name: "Save" });
      save.focus();
      fireEvent.click(save);
      const line = screen.getByText(words);
      expect(line.closest("[role],[aria-live]")).toBe(before);
      expect(before).not.toHaveClass("sr-only");
      expect(document.activeElement).toBe(save);
    },
  );

  it("the same wait twice > a new line in the same region, so it is read twice", () => {
    render(<Page make={RATE_LIMITED} />);
    const region = screen.getByRole("status");
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    const first = screen.getByText("Too many requests right now.");
    fireEvent.click(save);
    const second = screen.getByText("Too many requests right now.");
    expect(second).not.toBe(first);
    expect(second.closest("[role]")).toBe(region);
  });

  it("focus already on the page body > the line takes focus outside the region and never passes through it", () => {
    render(<Page make={RATE_LIMITED} />);
    const region = screen.getByRole("status");
    const added: Node[] = [];
    const watch = new MutationObserver((records) => {
      for (const r of records) added.push(...r.addedNodes);
    });
    watch.observe(region, { childList: true, subtree: true });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(screen.getByRole("button", { name: "Send without focus" }));
    const line = screen.getByText("Too many requests right now.");
    // Records still queued for the callback are read too, before disconnect.
    for (const r of watch.takeRecords()) added.push(...r.addedNodes);
    watch.disconnect();
    expect(added).toEqual([]);
    expect(region.textContent).toBe("");
    expect(line.closest("[role]")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.contains(line)).toBe(true);
  });

  it("a wait drawn on the first render while focus is on the page body > the line takes focus, outside the region", () => {
    render(<ErrorLine error={RATE_LIMITED()} onRetry={() => {}} />);
    const line = screen.getByText("Too many requests right now.");
    expect(screen.getByRole("status").contains(line)).toBe(false);
    expect(document.activeElement?.contains(line)).toBe(true);
  });

  it("the press removes Save in the same update > the line moves to its focus slot and takes focus", () => {
    render(<Page make={RATE_LIMITED} removes />);
    const region = screen.getByRole("status");
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    const line = screen.getByText("Too many requests right now.");
    expect(region.contains(line)).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.contains(line)).toBe(true);
  });

  it("the press turns Save off in the same update (disabled={busy}) > the line takes focus in its slot and never passes through the region", () => {
    function BusyPage() {
      const [error, setError] = useState<unknown>(null);
      const [busy, setBusy] = useState(false);
      return (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setError(RATE_LIMITED());
            }}
          >
            Save
          </button>
          <ErrorLine error={error} onRetry={() => {}} />
        </>
      );
    }
    render(<BusyPage />);
    const region = screen.getByRole("status");
    const added: Node[] = [];
    const watch = new MutationObserver((records) => {
      for (const r of records) added.push(...r.addedNodes);
    });
    watch.observe(region, { childList: true, subtree: true });
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    const line = screen.getByText("Too many requests right now.");
    for (const r of watch.takeRecords()) added.push(...r.addedNodes);
    watch.disconnect();
    expect(save).toBeDisabled();
    expect(added).toEqual([]);
    expect(region.contains(line)).toBe(false);
    expect(document.activeElement).not.toBe(save);
    expect(document.activeElement?.contains(line)).toBe(true);
  });

  it("a failure that needs a decision > an alert outside the status region, which stays empty", () => {
    render(<Page make={() => answer(409, "")} />);
    const region = screen.getByRole("status");
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Someone changed it since you opened it.",
    );
    expect(region.textContent).toBe("");
  });
});

describe("ErrorLine: a second error", () => {
  it("an identical error again > drawn as a new line, so it is announced again", () => {
    function Page() {
      const [error, setError] = useState<unknown>(answer(409, ""));
      return (
        <>
          <button type="button" onClick={() => setError(answer(409, ""))}>
            Save again
          </button>
          <ErrorLine error={error} onReload={() => {}} />
        </>
      );
    }
    render(<Page />);
    const first = screen.getByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Save again" }));
    const second = screen.getByRole("alert");
    expect(second).toHaveTextContent("Someone changed it since you opened it.");
    expect(second).not.toBe(first);
  });

  it("a 429 replaced by a 500 > the countdown stops and never retries", () => {
    const onRetry = vi.fn();
    function Page() {
      const [error, setError] = useState<unknown>(
        answer(429, "", { "retry-after": "2" }),
      );
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setError(answer(500, envelope(500, "Internal server error")))
            }
          >
            Next
          </button>
          <ErrorLine error={error} onRetry={onRetry} />
        </>
      );
    }
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(onRetry).not.toHaveBeenCalled();
  });
});

describe("ErrorLine: focus never falls to the body when the line goes (#5710 round 3)", () => {
  const SERVER_500 = () => answer(500, envelope(500, "Internal server error"));
  const CONFLICT = () => answer(409, envelope(409, "The offer changed."));

  /**
   * A page in the frame's main panel (or a dialog, with `inDialog`) whose
   * buttons on the line clear the error while the page acts, as a mutation's
   * error does when it runs again; `next` is the error the action then meets.
   */
  function FramedPage({
    first,
    next = null,
    inDialog = false,
  }: {
    first: () => unknown;
    next?: (() => unknown) | null;
    inDialog?: boolean;
  }) {
    const [error, setError] = useState<unknown>(first);
    const settle = () => setError(next ? next() : null);
    const line = (
      <ErrorLine
        error={error}
        onRetry={settle}
        onCheck={settle}
        onReload={settle}
      />
    );
    return (
      <main>
        <h1 tabIndex={-1}>Brand</h1>
        {inDialog ? (
          <div role="dialog" aria-label="Edit brand" tabIndex={-1}>
            {line}
          </div>
        ) : (
          line
        )}
      </main>
    );
  }

  it.each([
    ["Try again", SERVER_500],
    ["Check if it was saved", SERVER_500],
    ["Reload", CONFLICT],
  ])(
    "%s on the line, and the page clears the error while it acts > focus moves to the main panel, never the body",
    (name, first) => {
      render(<FramedPage first={first} />);
      const button = screen.getByRole("button", { name });
      act(() => {
        button.focus();
      });
      fireEvent.click(button);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(screen.getByRole("main"));
    },
  );

  it("Try again, and the retry fails again > the new line takes focus from the main panel", () => {
    render(<FramedPage first={SERVER_500} next={CONFLICT} />);
    const retry = screen.getByRole("button", { name: "Try again" });
    act(() => {
      retry.focus();
    });
    fireEvent.click(retry);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(document.activeElement).toBe(alert);
  });

  it("Try again, and the retry meets a rate limit > the wait line takes focus in its slot, outside the status region", () => {
    render(
      <FramedPage
        first={SERVER_500}
        next={() => answer(429, "", { "retry-after": "5" })}
      />,
    );
    const retry = screen.getByRole("button", { name: "Try again" });
    act(() => {
      retry.focus();
    });
    fireEvent.click(retry);
    const line = screen.getByText("Too many requests right now.");
    expect(screen.getByRole("status").contains(line)).toBe(false);
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.contains(line)).toBe(true);
  });

  it("a focused wait line that retries on its own, and the page clears the error > focus moves to the main panel", () => {
    render(
      <FramedPage first={() => answer(429, "", { "retry-after": "2" })} />,
    );
    const line = screen.getByText("Too many requests right now.");
    expect(document.activeElement?.contains(line)).toBe(true);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText("Too many requests right now.")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("the line in a dialog > focus stays in the dialog, on its box, never the main panel behind it", () => {
    render(<FramedPage first={SERVER_500} inDialog />);
    const retry = screen.getByRole("button", { name: "Try again" });
    act(() => {
      retry.focus();
    });
    fireEvent.click(retry);
    expect(document.activeElement).toBe(screen.getByRole("dialog"));
  });

  it.each([
    ["a failure", () => answer(500, envelope(500, "Internal server error"))],
    ["a wait", () => answer(429, "", { "retry-after": "5" })],
  ])(
    "%s on a line outside a dialog whose box has focus > the line leaves focus in the dialog",
    (_label, make) => {
      function Page() {
        const [error, setError] = useState<unknown>(null);
        return (
          <main>
            <div role="dialog" aria-label="Edit brand" tabIndex={-1}>
              <button type="button" onClick={() => setError(make())}>
                Fail behind
              </button>
            </div>
            <ErrorLine error={error} onRetry={() => {}} />
          </main>
        );
      }
      render(<Page />);
      const dialog = screen.getByRole("dialog");
      act(() => {
        dialog.focus();
      });
      act(() => {
        screen
          .getByRole("button", { name: "Fail behind" })
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(document.activeElement).toBe(dialog);
    },
  );

  it("the error clears while focus is elsewhere > focus stays where it is", () => {
    render(<FramedPage first={SERVER_500} />);
    const heading = screen.getByRole("heading", { name: "Brand" });
    act(() => {
      heading.focus();
    });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(document.activeElement).toBe(heading);
  });
});

describe("ErrorLine: `about` names what failed (#5710 review L3)", () => {
  const ABOUT = "Could not load the withdrawal totals.";

  it("a failure that needs a decision > the alert reads what failed first", () => {
    render(
      <ErrorLine
        error={answer(503, envelope(503, "Down."))}
        op="read"
        about={ABOUT}
        onRetry={() => {}}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("The server had a problem.");
  });

  it("a refusal > the grey refusal line reads what failed first", () => {
    render(
      <ErrorLine
        error={answer(403, envelope(403, "Head office only."))}
        op="read"
        about={ABOUT}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent?.startsWith(ABOUT)).toBe(true);
    expect(alert).toHaveTextContent("Head office only.");
  });

  it("a wait the kit ends itself > its status reads what failed first", () => {
    holdFocus();
    render(
      <ErrorLine
        error={answer(429, envelope(429, "Slow down"), { "retry-after": "3" })}
        op="read"
        about={ABOUT}
        onRetry={() => {}}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent?.startsWith(ABOUT)).toBe(true);
    expect(status).toHaveTextContent("Too many requests right now.");
  });

  it("no error > nothing is drawn or read, `about` included", () => {
    render(<ErrorLine error={null} about={ABOUT} />);
    expect(screen.queryByText(ABOUT)).toBeNull();
  });
});

/**
 * What a screen reader reads out of a live region as it changes: its text and
 * each control's name, never a part marked `aria-hidden`.
 */
function announced(region: Element): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? "");
      return;
    }
    if (!(node instanceof Element)) return;
    if (node.getAttribute("aria-hidden") === "true") return;
    const label = node.getAttribute("aria-label");
    if (label) {
      parts.push(` ${label} `);
      return;
    }
    node.childNodes.forEach(walk);
  };
  walk(region);
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

describe("ErrorLine: Ref, the correlation id under the support code (#5710 E2)", () => {
  const ID = "3f2b8c1e-9d4a-4e6b-8a7c-1d2e3f4a5b6c";
  const writeText = vi.fn<(text: string) => Promise<void>>();

  beforeEach(() => {
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", {
      ...navigator,
      onLine: true,
      clipboard: { writeText },
    });
  });

  /** The line's own "Ref: <id>" row, and its place after the support code. */
  function refRow(code: string) {
    const row = screen.getByText(`Ref: ${ID}`);
    const codeLine = screen.getByText(code);
    expect(
      codeLine.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    return row;
  }

  it("a failure with x-request-id > 'Ref: <id>' under the code, and its copy button copies exactly the id", async () => {
    render(
      <ErrorLine
        error={answer(500, envelope(500, "Internal server error"), {
          "x-request-id": ID,
        })}
        onRetry={() => {}}
      />,
    );
    refRow("HTTP 500");
    const copy = screen.getByRole("button", { name: "Copy reference" });
    expect(copy).toHaveAccessibleDescription(`Ref: ${ID}`);
    await act(async () => {
      fireEvent.click(copy);
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(ID);
    expect(screen.getByText("Copied")).toBeInTheDocument();
    // Copying is not an answer to the failure: the line and Try again stay.
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  it("the alert reads the words and the code, not the copy button", () => {
    render(
      <ErrorLine
        error={answer(409, envelope(409, "Changed"), { "x-request-id": ID })}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("HTTP 409");
    expect(
      within(alert).queryByRole("button", { name: "Copy reference" }),
    ).toBeNull();
    expect(announced(alert)).not.toContain(ID);
    expect(
      screen.getByRole("button", { name: "Copy reference" }),
    ).toBeInTheDocument();
    // Outside the alert, the Ref reads as text when the admin moves to it.
    expect(screen.getByText(`Ref: ${ID}`)).not.toHaveAttribute("aria-hidden");
  });

  it("a refusal > Ref under the code, then Report this problem (#5710 E3): the copy button is its only other button, still no Try again", () => {
    render(
      <ErrorLine
        error={answer(403, envelope(403, "Only Super Admins can pay out."), {
          "X-Request-Id": ID,
        })}
        onRetry={() => {}}
      />,
    );
    refRow("HTTP 403");
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAccessibleName("Copy reference");
    expect(buttons[0]).toHaveAccessibleDescription(`Ref: ${ID}`);
    expect(buttons[1]).toHaveTextContent("Report this problem");
  });

  it("a wait (429) > Ref under the code inside the wait line", () => {
    holdFocus();
    render(
      <ErrorLine
        error={answer(
          429,
          envelope(429, "Slow down", { code: "RATE_LIMITED" }),
          {
            "retry-after": "3",
            "x-request-id": ID,
          },
        )}
        onRetry={() => {}}
      />,
    );
    // The line's own status region; the copy button's "Copied" status sits inside it.
    const [status] = screen.getAllByRole("status");
    expect(within(status).getByText(`Ref: ${ID}`)).toBeInTheDocument();
    refRow("HTTP 429 · RATE_LIMITED");
    // Review round 1, L1: the status reads the wait, never the 36-character id.
    expect(announced(status)).toContain("HTTP 429 · RATE_LIMITED");
    expect(announced(status)).not.toContain(ID);
    const copy = within(status).getByRole("button", { name: "Copy reference" });
    expect(copy).toHaveAccessibleDescription(`Ref: ${ID}`);
  });

  it("a wait that takes focus > focus reads the wait, not the id; the copy button still names it", () => {
    render(
      <ErrorLine
        error={answer(
          429,
          envelope(429, "Slow down", { code: "RATE_LIMITED" }),
          { "retry-after": "3", "x-request-id": ID },
        )}
        onRetry={() => {}}
      />,
    );
    const focused = document.activeElement as HTMLElement;
    expect(focused).not.toBe(document.body);
    expect(within(focused).getByText(`Ref: ${ID}`)).toBeVisible();
    expect(announced(focused)).toContain("HTTP 429 · RATE_LIMITED");
    expect(announced(focused)).not.toContain(ID);
    expect(
      within(focused).getByRole("button", { name: "Copy reference" }),
    ).toHaveAccessibleDescription(`Ref: ${ID}`);
  });

  it.each<[string, () => unknown, boolean]>([
    [
      "a failure",
      () => answer(500, envelope(500, "x"), { "x-request-id": ID }),
      true,
    ],
    [
      "a refusal",
      () => answer(403, envelope(403, "No."), { "x-request-id": ID }),
      true,
    ],
    [
      "a wait",
      () =>
        answer(429, envelope(429, "Slow down"), {
          "retry-after": "3",
          "x-request-id": ID,
        }),
      false,
    ],
  ])(
    "%s > the copy button is the kit's 36px control (review round 1, L4)",
    (_label, error, hold) => {
      if (hold) holdFocus();
      render(<ErrorLine error={error()} onRetry={() => {}} />);
      const copy = screen.getByRole("button", { name: "Copy reference" });
      expect(copy.className).toContain("h-9");
      expect(copy.className).toContain("w-9");
      expect(copy.className).not.toContain("h-6");
    },
  );

  it("the id wraps anywhere on a phone, so the line never scrolls sideways", () => {
    render(
      <ErrorLine
        error={answer(500, envelope(500, "x"), { "x-request-id": ID })}
      />,
    );
    const row = screen.getByText(`Ref: ${ID}`);
    expect(row.className).toContain("[overflow-wrap:anywhere]");
    expect(row.className).toContain("font-ggc-mono");
  });

  it.each<[string, Record<string, string>]>([
    ["no x-request-id", {}],
    ["an x-request-id that is not a UUID", { "x-request-id": "a@b.co" }],
  ])("an answer with %s > no Ref and no copy button", (_label, headers) => {
    const { container } = render(
      <ErrorLine error={answer(500, envelope(500, "x"), headers)} />,
    );
    expect(container.textContent).not.toContain("Ref:");
    expect(screen.queryByRole("button", { name: /Copy reference/ })).toBeNull();
  });

  it("no answer at all > no Ref", () => {
    const { container } = render(<ErrorLine error={new EmptyAnswerError()} />);
    expect(container.textContent).not.toContain("Ref:");
  });
});
