// @vitest-environment happy-dom
/**
 * The error kit's toasts (#5710 E1): background events, drawn at the body.
 * Errors that need a decision stay until dismissed and are alerts; info
 * toasts are statuses that close after about 5 seconds, held while the
 * pointer or focus is inside. At most 3 at once, above the phone dock, and
 * never taking focus.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import ToastStack, { pushToast, type StackToast } from "./ToastStack";
import { EmptyAnswerError, requestKey, settleRequestKey } from "./errorCases";

const answer = (
  status: number,
  data: unknown = "",
  headers: Record<string, string> = {},
) => ({ status, data, headers });

/** The filter's 500: it may have come after the commit, so it may have saved. */
const SERVER_500 = answer(500, {
  statusCode: 500,
  message: "Internal server error",
});

/** A 503 the API sends only before any write: nothing was saved. */
const SERVER_REFUSED = answer(503, {
  statusCode: 503,
  message: "Giving rewards from a list is switched off.",
  code: "REWARD_BATCH_DISABLED",
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { ...navigator, onLine: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A page holding its toasts, as a page does: dismiss removes by id. */
function Page({
  initial,
  onDismissed,
}: {
  initial: StackToast[];
  onDismissed?: (id: string) => void;
}) {
  const [toasts, setToasts] = useState<StackToast[]>(initial);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          setToasts((list) =>
            pushToast(list, {
              id: "late",
              tone: "error",
              subject: "Late export",
              error: answer(409, ""),
            }),
          )
        }
      >
        Add one
      </button>
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => {
          onDismissed?.(id);
          setToasts((list) => list.filter((t) => t.id !== id));
        }}
      />
    </>
  );
}

const alerts = () => screen.getByRole("alert");
const statuses = () => screen.getByRole("status");

describe("ToastStack: live regions", () => {
  it("nothing to show > both regions are in the page, empty, at the body", () => {
    const { container } = render(
      <ToastStack toasts={[]} onDismiss={() => {}} />,
    );
    expect(alerts().textContent).toBe("");
    expect(statuses().textContent).toBe("");
    // Drawn at the body, so a transformed page column does not move it.
    expect(container.contains(alerts())).toBe(false);
    expect(alerts().closest("body")).toBe(document.body);
  });

  it("an error that needs a decision > in the alert region; info > in the status region", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "a",
            tone: "error",
            subject: "Brands list refresh",
            error: SERVER_500,
          },
          { id: "b", tone: "info", title: "Export ready", text: "brands.csv" },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(alerts()).toHaveTextContent(
      "The server had a problem. It may have been saved.",
    );
    expect(alerts()).not.toHaveTextContent(/nothing was saved/i);
    expect(alerts()).toHaveTextContent("HTTP 500");
    expect(alerts()).not.toHaveTextContent("Export ready");
    expect(statuses()).toHaveTextContent("Export ready");
    expect(statuses()).toHaveTextContent("brands.csv");
  });

  it("a wait the kit ends itself (rate limit, offline) > in the status region, not an alert", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "slow",
            tone: "error",
            subject: "Brands list refresh",
            error: answer(429, "", { "retry-after": "5" }),
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(statuses()).toHaveTextContent("Too many requests right now.");
    expect(alerts().textContent).toBe("");
  });

  it("both regions read only what changed, not every toast again", () => {
    render(<ToastStack toasts={[]} onDismiss={() => {}} />);
    expect(alerts()).toHaveAttribute("aria-atomic", "false");
    expect(statuses()).toHaveAttribute("aria-atomic", "false");
  });

  it("an offline toast, then the browser says online before its event > it keeps its case and its region", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const toast: StackToast = {
      id: "off",
      tone: "error",
      subject: "Brands list refresh",
      error: new Error("Couldn't reach the server."),
      onRetry: () => {},
    };
    function Holder() {
      const [n, setN] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setN(n + 1)}>
            Render {n}
          </button>
          <ToastStack toasts={[toast]} onDismiss={() => {}} />
        </>
      );
    }
    render(<Holder />);
    expect(statuses()).toHaveTextContent("You are offline.");
    vi.stubGlobal("navigator", { ...navigator, onLine: true });
    fireEvent.click(screen.getByRole("button", { name: /Render/ }));
    expect(statuses()).toHaveTextContent("You are offline.");
    expect(alerts().textContent).toBe("");
  });

  it("a toast added later never takes focus", () => {
    render(<Page initial={[]} />);
    const add = screen.getByRole("button", { name: "Add one" });
    add.focus();
    fireEvent.click(add);
    expect(alerts()).toHaveTextContent(
      "Someone changed it since you opened it.",
    );
    expect(document.activeElement).toBe(add);
  });
});

describe("ToastStack: how long a toast stays", () => {
  it("info > closes after 5 seconds", () => {
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[{ id: "i", tone: "info", title: "Export ready" }]}
        onDismissed={onDismissed}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText("Export ready")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onDismissed).toHaveBeenCalledWith("i");
    expect(screen.queryByText("Export ready")).toBeNull();
  });

  it("info under the pointer > held, then the time left runs out after the pointer leaves", () => {
    render(
      <Page initial={[{ id: "i", tone: "info", title: "Export ready" }]} />,
    );
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    const toast = screen.getByText("Export ready").closest("[data-toast]")!;
    fireEvent.pointerEnter(toast);
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("Export ready")).toBeInTheDocument();
    fireEvent.pointerLeave(toast);
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.getByText("Export ready")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText("Export ready")).toBeNull();
  });

  it("info with focus inside > held until focus leaves", () => {
    render(
      <Page initial={[{ id: "i", tone: "info", title: "Export ready" }]} />,
    );
    const close = within(statuses()).getByRole("button", {
      name: "Close message",
    });
    act(() => {
      close.focus();
    });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("Export ready")).toBeInTheDocument();
    act(() => {
      close.blur();
    });
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.queryByText("Export ready")).toBeNull();
  });

  it("info with focus moving inside it > still held", () => {
    render(
      <Page initial={[{ id: "i", tone: "info", title: "Export ready" }]} />,
    );
    const close = within(statuses()).getByRole("button", {
      name: "Close message",
    });
    const box = close.closest("[data-toast]")!;
    act(() => {
      close.focus();
    });
    // Focus leaves the button for another node inside the same toast.
    fireEvent.focusOut(close, { relatedTarget: box });
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByText("Export ready")).toBeInTheDocument();
  });

  it("info replaced under the same id > its 5 seconds start again", () => {
    function Replace() {
      const [toasts, setToasts] = useState<StackToast[]>([
        { id: "i", tone: "info", title: "Export ready" },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setToasts((list) =>
                pushToast(list, {
                  id: "i",
                  tone: "info",
                  title: "Second export ready",
                }),
              )
            }
          >
            Again
          </button>
          <ToastStack
            toasts={toasts}
            onDismiss={(id) =>
              setToasts((list) => list.filter((t) => t.id !== id))
            }
          />
        </>
      );
    }
    render(<Replace />);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    fireEvent.click(screen.getByRole("button", { name: "Again" }));
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByText("Second export ready")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByText("Second export ready")).toBeNull();
  });

  it("an error that needs a decision > stays until it is dismissed", () => {
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          {
            id: "e",
            tone: "error",
            subject: "Brands list refresh",
            error: new EmptyAnswerError(),
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });
    expect(alerts()).toHaveTextContent(
      "No answer came back. It may have been saved.",
    );
    expect(onDismissed).not.toHaveBeenCalled();
    fireEvent.click(
      within(alerts()).getByRole("button", { name: "Close message" }),
    );
    expect(onDismissed).toHaveBeenCalledWith("e");
    expect(alerts().textContent).toBe("");
  });

  it("a rate limit > tries again on its own when the wait ends, then closes", () => {
    const onRetry = vi.fn();
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          {
            id: "slow",
            tone: "error",
            subject: "Brands list refresh",
            error: answer(429, "", { "retry-after": "2" }),
            onRetry,
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    expect(screen.getByText("Trying again in 2 s")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith("slow");
  });

  it("offline > tries again once the browser is back online, then closes", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const onRetry = vi.fn();
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          {
            id: "off",
            tone: "error",
            subject: "Brands list refresh",
            error: new Error("Couldn't reach the server."),
            onRetry,
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    expect(statuses()).toHaveTextContent("You are offline.");
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith("off");
  });

  it("offline with no retry offered > tells the admin to try again, never that it tries on its own", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    render(
      <ToastStack
        toasts={[
          {
            id: "off",
            tone: "error",
            subject: "Brands list refresh",
            error: new Error("Couldn't reach the server."),
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(statuses()).toHaveTextContent("You are offline.");
    expect(statuses()).toHaveTextContent("Try again when you are back online.");
    expect(statuses()).not.toHaveTextContent("It tries again");
  });

  it("Try again in a toast > runs the page's retry and closes the toast", () => {
    const onRetry = vi.fn();
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          {
            id: "e",
            tone: "error",
            subject: "Brands list refresh",
            error: SERVER_500,
            onRetry,
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith("e");
  });

  it("a refusal toast > the server's words and no Try again", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "r",
            tone: "error",
            subject: "Brands list refresh",
            error: answer(403, { message: "Outside your markets." }),
            onRetry: () => {},
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(alerts()).toHaveTextContent("Outside your markets.");
    expect(screen.getByText("Outside your markets.")).toHaveClass(
      "text-ggc-ink-muted",
    );
    expect(
      within(alerts()).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });
});

describe("ToastStack: an error toast names what failed (#5710 round 2)", () => {
  it("two background failures with the same answer > each names its own subject, first, so they read differently", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "a",
            tone: "error",
            subject: "Export of October payouts",
            error: new EmptyAnswerError(),
          },
          {
            id: "b",
            tone: "error",
            subject: "Offer sync",
            error: new EmptyAnswerError(),
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    const boxes = [...alerts().querySelectorAll('[data-toast="error"]')];
    expect(boxes).toHaveLength(2);
    expect(boxes[0].textContent).toMatch(
      /^Export of October payouts\s*No answer came back\. It may have been saved\./,
    );
    expect(boxes[1].textContent).toMatch(
      /^Offer sync\s*No answer came back\. It may have been saved\./,
    );
    expect(boxes[0].textContent).not.toBe(boxes[1].textContent);
  });

  it("a background refresh that failed > names the list, and never says anything about saving", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "r",
            tone: "error",
            subject: "Brands list refresh",
            op: "read",
            error: answer(502, {
              statusCode: 502,
              message: "Involve did not answer the report request.",
            }),
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(alerts()).toHaveTextContent(
      "Brands list refresh" +
        "Could not load. The server had a problem." +
        "Involve did not answer the report request.",
    );
    expect(alerts()).not.toHaveTextContent(/saved/i);
  });

  it("a wait > its subject sits with its words in the status region", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    render(
      <ToastStack
        toasts={[
          {
            id: "off",
            tone: "error",
            subject: "Export of October payouts",
            error: new Error("Couldn't reach the server."),
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(statuses().textContent).toMatch(
      /^Export of October payouts\s*You are offline\./,
    );
    expect(alerts()).not.toHaveTextContent("Export of October payouts");
  });

  it("the same id again > the subject is drawn anew with the words, so it is read with them", () => {
    const first: StackToast = {
      id: "e",
      tone: "error",
      subject: "Offer sync",
      error: SERVER_500,
    };
    const { rerender } = render(
      <ToastStack toasts={[first]} onDismiss={() => {}} />,
    );
    const before = screen.getByText("Offer sync");
    rerender(
      <ToastStack
        toasts={[{ ...first, error: SERVER_500 }]}
        onDismiss={() => {}}
      />,
    );
    const after = screen.getByText("Offer sync");
    expect(after).not.toBe(before);
    expect(before.isConnected).toBe(false);
  });
});

describe("ToastStack: a page keeps its toast objects (#5710 round 2)", () => {
  /** A page that keeps its toasts in state and re-renders every second for a clock of its own. */
  function TickingPage({ initial }: { initial: StackToast[] }) {
    const [toasts, setToasts] = useState<StackToast[]>(initial);
    const [, setTick] = useState(0);
    useEffect(() => {
      const timer = setInterval(() => setTick((n) => n + 1), 1000);
      return () => clearInterval(timer);
    }, []);
    return (
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((list) => list.filter((t) => t.id !== id))}
      />
    );
  }

  it("a parent that re-renders every second with the same kept toasts > info still closes after 5 s, a rate limit still retries, and nothing is read again", () => {
    const onRetry = vi.fn();
    render(
      <TickingPage
        initial={[
          { id: "i", tone: "info", title: "Export ready" },
          {
            id: "w",
            tone: "error",
            subject: "Offer sync",
            error: answer(
              429,
              { message: "Slow down" },
              { "retry-after": "3" },
            ),
            onRetry,
          },
        ]}
      />,
    );
    const words = screen.getByText("Export ready");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // Re-rendered twice: the same nodes, so nothing is announced again.
    expect(screen.getByText("Export ready")).toBe(words);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText("Export ready")).toBeNull();
  });
});

describe("ToastStack: a background write's request key (#5710 round 2)", () => {
  it("a refusal made before writing after an earlier try got no answer (scope) > 'Not done this time', never 'Nothing was saved'", () => {
    const scope = "test:toast:give";
    requestKey(scope);
    settleRequestKey(scope, new EmptyAnswerError());
    render(
      <ToastStack
        toasts={[
          {
            id: "g",
            tone: "error",
            subject: "Rewards from the October list",
            error: SERVER_REFUSED,
            scope,
          },
        ]}
        onDismiss={() => {}}
      />,
    );
    expect(alerts()).toHaveTextContent(
      "Not done this time. An earlier try may have been saved.",
    );
    expect(alerts()).not.toHaveTextContent(/nothing was saved/i);
    settleRequestKey(scope);
  });
});

describe("ToastStack: a held wait still runs (#5710 round 2)", () => {
  const err = (id: string): StackToast => ({
    id,
    tone: "error",
    subject: `Save ${id}`,
    error: SERVER_500,
  });

  it("a fourth toast that is offline > held off screen, it still retries once the browser is back, and closes", () => {
    vi.stubGlobal("navigator", { ...navigator, onLine: false });
    const onRetry = vi.fn();
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          err("a"),
          err("b"),
          err("c"),
          {
            id: "off",
            tone: "error",
            subject: "Brands list refresh",
            op: "read",
            error: new Error("Couldn't reach the server."),
            onRetry,
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    expect(alerts()).toHaveTextContent("1 more message is waiting.");
    expect(statuses()).not.toHaveTextContent("You are offline.");
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith("off");
    expect(alerts()).not.toHaveTextContent("more message");
  });

  it("a fourth toast that is a rate limit > its wait runs off screen and it retries when the wait ends", () => {
    const onRetry = vi.fn();
    const onDismissed = vi.fn();
    render(
      <Page
        initial={[
          err("a"),
          err("b"),
          err("c"),
          {
            id: "slow",
            tone: "error",
            subject: "Offer sync",
            error: answer(
              429,
              { message: "Slow down" },
              { "retry-after": "3" },
            ),
            onRetry,
          },
        ]}
        onDismissed={onDismissed}
      />,
    );
    expect(onRetry).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismissed).toHaveBeenCalledWith("slow");
  });

  it("a held decision error > nothing runs for it: it waits for its place", () => {
    const onRetry = vi.fn();
    render(
      <Page
        initial={[
          err("a"),
          err("b"),
          err("c"),
          { ...err("d"), onRetry } as StackToast,
        ]}
      />,
    );
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(60_000);
    });
    expect(onRetry).not.toHaveBeenCalled();
    expect(alerts()).toHaveTextContent("1 more message is waiting.");
  });
});

describe("ToastStack: Close message is 36px (#5710 round 2)", () => {
  it("every toast's Close message button is the kit's 36px action size", () => {
    render(
      <ToastStack
        toasts={[
          { id: "i", tone: "info", title: "Export ready" },
          { id: "e", tone: "error", subject: "Offer sync", error: SERVER_500 },
        ]}
        onDismiss={() => {}}
      />,
    );
    const closes = screen.getAllByRole("button", { name: "Close message" });
    expect(closes).toHaveLength(2);
    for (const close of closes) {
      expect(close).toHaveClass("h-9", "w-9");
      expect(close).not.toHaveClass("h-7");
    }
  });
});

describe("ToastStack: at most 3", () => {
  const info = (id: string): StackToast => ({ id, tone: "info", title: id });
  const err = (id: string): StackToast => ({
    id,
    tone: "error",
    subject: "Brands list refresh",
    error: SERVER_500,
  });

  it("a fourth toast > the oldest info toast goes first", () => {
    const list = [err("e1"), info("i1"), err("e2")].reduce<StackToast[]>(
      pushToast,
      [],
    );
    expect(pushToast(list, err("e3")).map((t) => t.id)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
  });

  it("three errors waiting on a decision and an info toast > the info toast makes room: no error is dropped", () => {
    const noAnswer = (id: string): StackToast => ({
      id,
      tone: "error",
      subject: "Brands list refresh",
      error: new EmptyAnswerError(),
    });
    const list = [
      noAnswer("pay-1"),
      noAnswer("pay-2"),
      noAnswer("pay-3"),
    ].reduce<StackToast[]>(pushToast, []);
    expect(pushToast(list, info("i")).map((t) => t.id)).toEqual([
      "pay-1",
      "pay-2",
      "pay-3",
    ]);
  });

  it("three errors and a fourth error > none is dropped: the fourth waits behind the three", () => {
    const list = [err("e1"), err("e2"), err("e3")].reduce<StackToast[]>(
      pushToast,
      [],
    );
    expect(pushToast(list, err("e4")).map((t) => t.id)).toEqual([
      "e1",
      "e2",
      "e3",
      "e4",
    ]);
  });

  it("a fourth error on screen > 3 drawn, a line says one more waits, and it shows when one closes", () => {
    render(<Page initial={[err("e1"), err("e2"), err("e3"), err("e4")]} />);
    expect(document.querySelectorAll("[data-toast]")).toHaveLength(3);
    expect(alerts()).toHaveTextContent(
      "1 more message is waiting. Close one to see it.",
    );
    fireEvent.click(
      within(alerts()).getAllByRole("button", { name: "Close message" })[0],
    );
    expect(document.querySelectorAll("[data-toast]")).toHaveLength(3);
    expect(alerts()).not.toHaveTextContent("more message");
  });

  it("two more waiting > the line counts them", () => {
    render(
      <ToastStack
        toasts={[err("e1"), err("e2"), err("e3"), err("e4"), err("e5")]}
        onDismiss={() => {}}
      />,
    );
    expect(alerts()).toHaveTextContent(
      "2 more messages are waiting. Close one to see the next.",
    );
  });

  it("the same id again > replaced in place, not stacked", () => {
    const list = [err("e1"), info("i1")].reduce<StackToast[]>(pushToast, []);
    const again = { ...info("i1"), title: "Second export ready" };
    const next = pushToast(list, again);
    expect(next.map((t) => t.id)).toEqual(["e1", "i1"]);
    expect(next[1]).toBe(again);
  });

  it("handed more than 3 > draws only 3", () => {
    render(
      <ToastStack
        toasts={[err("e1"), err("e2"), info("i1"), err("e3"), info("i2")]}
        onDismiss={() => {}}
      />,
    );
    expect(document.querySelectorAll("[data-toast]")).toHaveLength(3);
  });
});

describe("ToastStack: where and how it is drawn", () => {
  it("above the phone dock on a phone, top right under the top bar on a desktop", () => {
    render(<ToastStack toasts={[]} onDismiss={() => {}} />);
    const stack = alerts().parentElement!;
    for (const token of [
      "fixed",
      "inset-x-4",
      // The dock's height, which the frame publishes on the window's root
      // below 768px (0 elsewhere, #5707), then a 1rem gap.
      "bottom-[calc(var(--admin-dock-height,0px)+1rem)]",
      "lg:top-20",
      "lg:right-6",
      "lg:w-[420px]",
    ]) {
      expect(stack.className.split(/\s+/)).toContain(token);
    }
    // Every bottom offset reads the dock (frame/dockClearance.guard.test.ts):
    // on a desktop the dock is 0, and the toasts stack from the top.
    expect(
      stack.className.split(/\s+/).filter((token) => /bottom-/.test(token)),
    ).toEqual(["bottom-[calc(var(--admin-dock-height,0px)+1rem)]"]);
  });

  it("no motion at all, so reduced motion has nothing to stop", () => {
    render(
      <ToastStack
        toasts={[
          {
            id: "e",
            tone: "error",
            subject: "Brands list refresh",
            error: SERVER_500,
          },
          { id: "i", tone: "info", title: "Export ready" },
        ]}
        onDismiss={() => {}}
      />,
    );
    const stack = alerts().parentElement!;
    for (const el of [stack, ...stack.querySelectorAll("*")]) {
      expect(String(el.getAttribute("class") ?? "")).not.toMatch(
        /\b(?:transition|animate-|duration-)/,
      );
    }
  });

  it("an identical toast again > drawn as a new node, so it is announced again", () => {
    function Repeat() {
      const [toasts, setToasts] = useState<StackToast[]>([
        {
          id: "e",
          tone: "error",
          subject: "Brands list refresh",
          error: SERVER_REFUSED,
        },
      ]);
      return (
        <>
          <button
            type="button"
            onClick={() =>
              setToasts((list) =>
                pushToast(list, {
                  id: "e",
                  tone: "error",
                  subject: "Brands list refresh",
                  error: SERVER_REFUSED,
                }),
              )
            }
          >
            Again
          </button>
          <ToastStack toasts={toasts} onDismiss={() => {}} />
        </>
      );
    }
    render(<Repeat />);
    const first = screen.getByText("Not done. Nothing was saved.");
    fireEvent.click(screen.getByRole("button", { name: "Again" }));
    const second = screen.getByText("Not done. Nothing was saved.");
    expect(second).not.toBe(first);
    expect(document.querySelectorAll("[data-toast]")).toHaveLength(1);
  });

  it.each(["Close message", "Try again"])(
    "a toast replaced under the same id while its %s button has focus > the box and the button stay, so focus stays",
    (name) => {
      const onRetry = () => {};
      function Repeat() {
        const [toasts, setToasts] = useState<StackToast[]>([
          {
            id: "e",
            tone: "error",
            subject: "Brands list refresh",
            error: SERVER_500,
            onRetry,
          },
        ]);
        return (
          <>
            <button
              type="button"
              onClick={() =>
                setToasts((list) =>
                  pushToast(list, {
                    id: "e",
                    tone: "error",
                    subject: "Brands list refresh",
                    error: SERVER_500,
                    onRetry,
                  }),
                )
              }
            >
              Again
            </button>
            <ToastStack toasts={toasts} onDismiss={() => {}} />
          </>
        );
      }
      render(<Repeat />);
      const button = within(alerts()).getByRole("button", { name });
      const box = button.closest("[data-toast]");
      const title = "The server had a problem. It may have been saved.";
      const words = screen.getByText(title);
      act(() => {
        button.focus();
      });
      // The page replaces the toast (a background retry failed again) from
      // its own code, not a press: focus stays where the admin put it.
      const again = screen.getByRole("button", { name: "Again" });
      act(() => {
        again.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(within(alerts()).getByRole("button", { name })).toBe(button);
      expect(button.closest("[data-toast]")).toBe(box);
      expect(document.activeElement).toBe(button);
      expect(screen.getByText(title)).not.toBe(words);
    },
  );
});
