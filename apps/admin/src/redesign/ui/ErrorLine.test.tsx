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
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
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
      const buttons = screen.getAllByRole("button").map((b) => b.textContent);
      expect(buttons).toEqual(["Check if it was saved", "Try again"]);
    },
  );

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
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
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
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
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
    expect(screen.queryByRole("button")).toBeNull();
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
    const buttons = screen.getAllByRole("button").map((b) => b.textContent);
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
