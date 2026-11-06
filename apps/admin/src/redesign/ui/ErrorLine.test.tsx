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
import { EmptyAnswerError } from "./errorCases";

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

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { ...navigator, onLine: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("ErrorLine: one line per case", () => {
  it("no error > draws nothing", () => {
    const { container } = render(<ErrorLine error={null} />);
    expect(container.textContent).toBe("");
  });

  it("server 5xx > 'Not done. Nothing was saved.' as an alert, the code underneath, and Try again", () => {
    const onRetry = vi.fn();
    render(
      <ErrorLine
        error={answer(500, envelope(500, "Internal server error"))}
        onRetry={onRetry}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Not done. Nothing was saved.");
    expect(alert).toHaveTextContent("HTTP 500");
    expect(alert).not.toHaveTextContent("Internal server error");
    expect(screen.getByText("Not done. Nothing was saved.")).toHaveClass(
      "text-ggc-danger",
    );
    expect(screen.getByText("HTTP 500")).toHaveClass(
      "text-ggc-caption",
      "text-ggc-ink-faint",
      "font-ggc-mono",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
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
