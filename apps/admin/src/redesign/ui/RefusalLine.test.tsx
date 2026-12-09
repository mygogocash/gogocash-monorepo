// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import RefusalLine, { useRefusalFocus } from "./RefusalLine";

const OUT_OF_SCOPE = "This record is outside your assigned markets.";

afterEach(cleanup);

describe("RefusalLine: a read the server refused (#5363)", () => {
  it("is the server's words in one grey line, announced, that can take focus", () => {
    render(
      <RefusalLine
        error={{
          status: 403,
          data: { statusCode: 403, message: OUT_OF_SCOPE },
        }}
      />,
    );
    const line = screen.getByRole("alert");
    expect(line.tagName).toBe("P");
    expect(line.textContent).toBe(OUT_OF_SCOPE);
    // Grey, as a refusal reads on every redesign page: never the danger
    // colour of Could not load, which comes with Try again.
    expect(line).toHaveClass("text-ggc-body", "text-ggc-ink-muted", "m-0");
    expect(line).not.toHaveClass("text-ggc-danger");
    // A browser focuses a line only when it carries tabindex.
    expect(line).toHaveAttribute("tabindex", "-1");
    // No Try again: trying again cannot change a refusal.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a 403 with no words of its own reads the plain no-permission line", () => {
    render(<RefusalLine error={{ status: 403, data: "" }} />);
    expect(screen.getByRole("alert").textContent).toBe(
      "You don't have permission to do that. Ask an administrator if you need access.",
    );
  });
});

/**
 * A read that can fail: Try again while it is not refused, the refusal line
 * once it is, as a page draws it.
 */
function Read({ refused }: { refused: boolean }) {
  const { ref, retried } = useRefusalFocus(refused);
  return (
    <>
      <button type="button">Elsewhere</button>
      {refused ? (
        <RefusalLine
          ref={ref}
          error={{ status: 403, data: { message: OUT_OF_SCOPE } }}
        />
      ) : (
        <button type="button" onClick={retried}>
          Try again
        </button>
      )}
    </>
  );
}

describe("useRefusalFocus: where focus goes when a refusal takes Try again away (#5363)", () => {
  it("a Try again that comes back refused moves focus to the refusal's words, never the page body", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Read refused={false} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    // The button goes with the refusal, and focus with it.
    rerender(<Read refused />);
    expect(document.activeElement).toBe(screen.getByRole("alert"));
  });

  it("a Try again whose focus was parked on the main panel moves on to the refusal's words", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Read refused={false} />, {
      container: document.body.appendChild(
        Object.assign(document.createElement("main"), { tabIndex: -1 }),
      ),
    });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    // The read runs and the button goes: focus waits on the main panel, as
    // KeepFocus leaves it.
    const main = document.querySelector("main") as HTMLElement;
    main.focus();
    rerender(<Read refused />);
    expect(document.activeElement).toBe(screen.getByRole("alert"));
    main.remove();
  });

  it("leaves focus on a main panel that does not hold the refusal", async () => {
    const user = userEvent.setup();
    const other = document.body.appendChild(
      Object.assign(document.createElement("main"), { tabIndex: -1 }),
    );
    const { rerender } = render(<Read refused={false} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    other.focus();
    rerender(<Read refused />);
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("a refusal on the first read takes no focus: nothing was pressed", () => {
    render(<Read refused />);
    expect(document.activeElement).toBe(document.body);
  });

  it("a refusal with no Try again since takes no focus", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Read refused={false} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    rerender(<Read refused />);
    // Focus taken once; the admin moves on, and the read answers again.
    screen.getByRole("button", { name: "Elsewhere" }).focus();
    rerender(<Read refused={false} />);
    (document.activeElement as HTMLElement | null)?.blur();
    rerender(<Read refused />);
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves focus the admin has moved since where it is", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Read refused={false} />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();
    rerender(<Read refused />);
    expect(document.activeElement).toBe(elsewhere);
  });
});
