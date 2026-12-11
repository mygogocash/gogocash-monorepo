// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminListCard } from "./AdminListCard";

afterEach(cleanup);

describe("AdminListCard", () => {
  it("given a title, status, and action > then all three are visible", () => {
    render(
      <AdminListCard
        title="Ada User"
        status={<span>Active</span>}
        actions={<button type="button">Actions</button>}
      />,
    );
    expect(screen.getByText("Ada User")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Actions" })).toBeInTheDocument();
  });

  it("given facts > then each label and value is shown", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          { label: "Email", value: "ada@example.com" },
          { label: "Market", value: "TH" },
        ]}
      />,
    );
    expect(screen.getByText("Email")).toBeInTheDocument();
    expect(screen.getByText("ada@example.com")).toBeInTheDocument();
    expect(screen.getByText("Market")).toBeInTheDocument();
    expect(screen.getByText("TH")).toBeInTheDocument();
  });

  it("given onClick > when the card body is clicked > then it fires, and Actions does not", () => {
    const onClick = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        actions={
          <button type="button" onClick={(e) => e.stopPropagation()}>
            Actions
          </button>
        }
      />,
    );
    fireEvent.click(screen.getByText("Ada User"));
    expect(onClick).toHaveBeenCalledTimes(1);
    onClick.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  /**
   * The keyboard twin of the case above, and it was live: the wrapper stopped
   * `click` but the card's own `onKeyDown` still saw Enter and Space from
   * inside the Actions slot, so a keyboard operator pressing Actions opened the
   * row instead of the menu. On the withdraw queue that is the payout modal.
   *
   * The Actions child here deliberately does NOT stop the event itself — the
   * sibling case above passes even with the card's guard deleted, because its
   * stub does the stopping. This one has to fail if the card stops guarding.
   */
  it("given onClick > when Actions is activated by keyboard > then the card does not open", () => {
    const onClick = vi.fn();
    const onSelect = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        actions={
          <button type="button" onClick={onSelect}>
            Actions
          </button>
        }
      />,
    );

    const trigger = screen.getByRole("button", { name: "Actions" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: " " });
    expect(onClick).not.toHaveBeenCalled();

    // The card itself still opens from the keyboard — the guard is scoped to
    // the Actions slot, not a blanket removal of keyboard access.
    fireEvent.keyDown(screen.getByText("Ada User"), { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("AdminListCard > facts on a phone (#9005)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function stubClipboard() {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    return writeText;
  }

  it("given a fact with copy text > then its copy button puts exactly that text on the clipboard and the card does not open", async () => {
    const writeText = stubClipboard();
    const onClick = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        facts={[
          {
            label: "Account no.",
            value: "660-984045-8",
            copy: "6609840458",
            copyTitle: "Copy account number",
          },
        ]}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Copy account number" }),
    );

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("6609840458");
    });
    expect(onClick).not.toHaveBeenCalled();
  });

  // The keyboard twin of the tap above: the card's own onKeyDown sees Enter
  // and Space from anywhere inside it, as the Actions case in the first block.
  it("given onClick > when a fact's copy button gets Enter or Space > then the card does not open", () => {
    stubClipboard();
    const onClick = vi.fn();
    render(
      <AdminListCard
        title="Ada User"
        onClick={onClick}
        facts={[
          {
            label: "Account no.",
            value: "6609840458",
            copy: "6609840458",
            copyTitle: "Copy account number",
          },
        ]}
      />,
    );
    const copy = screen.getByRole("button", { name: "Copy account number" });

    fireEvent.keyDown(copy, { key: "Enter" });
    fireEvent.keyDown(copy, { key: " " });
    expect(onClick).not.toHaveBeenCalled();
  });

  // The chip is opt-in on the copy button (a table row would overflow), so
  // the card must ask for it: a thumb cannot hit the 18px desktop icon.
  it("given a fact with copy text > then its copy button is a 44px chip below 768px", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          {
            label: "Account no.",
            value: "6609840458",
            copy: "6609840458",
            copyTitle: "Copy account number",
          },
        ]}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Copy account number" }),
    ).toHaveClass("max-md:min-h-11", "max-md:min-w-11", "max-md:bg-gray-100");
  });

  it("given copy text with spaces around it > then the clipboard gets the text without them", async () => {
    const writeText = stubClipboard();
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          {
            label: "Email",
            value: "ada@example.com",
            copy: "  ada@example.com \n",
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy email" }));

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledTimes(1);
    });
    expect(writeText).toHaveBeenCalledWith("ada@example.com");
  });

  it("given copy text and no copyTitle > then the button is named after the label", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          { label: "Email", value: "ada@example.com", copy: "ada@example.com" },
        ]}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Copy email" }),
    ).toBeInTheDocument();
  });

  it("given blank or missing copy text > then the fact has no copy button", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          { label: "Account name", value: "N/A", copy: "   " },
          { label: "Bank", value: "SCB", copy: null },
          { label: "Market", value: "TH" },
        ]}
      />,
    );

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("given an emphasised fact > then its value is drawn larger than the others", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[
          { label: "Transfer", value: "244.95 THB", emphasis: true },
          { label: "Bank", value: "SCB" },
        ]}
      />,
    );

    const transfer = screen.getByText("244.95 THB").closest("dd");
    const bank = screen.getByText("SCB").closest("dd");
    expect(transfer).toHaveClass("text-head-md", "font-semibold");
    expect(bank).toHaveClass("text-sm");
    expect(bank).not.toHaveClass("text-head-md");
  });

  it("given facts > then each one sits on one line: the label column, then the value", () => {
    render(
      <AdminListCard
        title="Ada User"
        facts={[{ label: "Market", value: "TH" }]}
      />,
    );

    const row = screen.getByText("Market").parentElement;
    expect(row).toHaveClass("grid", "grid-cols-[5.5rem_minmax(0,1fr)]");
    expect(row?.querySelector("dt")).toHaveTextContent("Market");
    expect(row?.querySelector("dd")).toHaveTextContent("TH");
  });
});

/**
 * #9005 follow-up: at 390px the title, the status badge and the Actions menu
 * shared one row, so a long unbroken name (`olivia_anderson_15`) ran under the
 * badge. On a phone the name now takes its own row and wraps anywhere; the
 * status and Actions share the row under it. The DOM keeps reading order
 * (name, subtitle, status, Actions), so focus order matches what is drawn.
 */
describe("AdminListCard phone header (#9005)", () => {
  const LONG = "olivia_anderson_15_member_with_a_long_unbroken_name";

  /** The block that holds the name: the one that takes a full row below 640px. */
  function identityOf(heading: HTMLElement): HTMLElement | null {
    let node: HTMLElement | null = heading.parentElement;
    while (node && node.tagName !== "ARTICLE") {
      if (node.classList.contains("max-sm:basis-full")) return node;
      node = node.parentElement;
    }
    return null;
  }

  it("given a long unbroken name and email > then both wrap anywhere instead of running under the badge", () => {
    render(
      <AdminListCard
        title={LONG}
        subtitle="olivia_anderson_15@example.com"
        status={<span>Pending</span>}
        actions={<button type="button">Actions</button>}
      />,
    );
    expect(screen.getByRole("heading", { name: LONG })).toHaveClass(
      "[overflow-wrap:anywhere]",
    );
    expect(screen.getByText("olivia_anderson_15@example.com")).toHaveClass(
      "[overflow-wrap:anywhere]",
    );
  });

  it("given a status and actions > then below 640px the name takes its own row, and the status and Actions share the next one", () => {
    render(
      <AdminListCard
        leading={<span>OA</span>}
        title="Ada User"
        subtitle="ada@example.com"
        status={<span>Pending</span>}
        actions={<button type="button">Actions</button>}
      />,
    );
    const heading = screen.getByRole("heading", { name: "Ada User" });
    const identity = identityOf(heading);
    expect(identity).not.toBeNull();
    // The avatar and subtitle stay with the name; the status and Actions do not.
    expect(identity).toContainElement(screen.getByText("OA"));
    expect(identity).toContainElement(screen.getByText("ada@example.com"));
    expect(identity).not.toContainElement(screen.getByText("Pending"));
    expect(identity).not.toContainElement(
      screen.getByRole("button", { name: "Actions" }),
    );
    // One wrapping row holds all three, so a tablet still draws them side by side.
    const row = identity?.parentElement;
    expect(row).toHaveClass("flex", "flex-wrap");
    expect(row).toContainElement(screen.getByText("Pending"));
    expect(row).toContainElement(
      screen.getByRole("button", { name: "Actions" }),
    );
  });

  it("given a status and actions > then the DOM reads name, subtitle, status, then Actions", () => {
    render(
      <AdminListCard
        title="Ada User"
        subtitle="ada@example.com"
        status={<span>Pending</span>}
        actions={<button type="button">Actions</button>}
      />,
    );
    const order = [
      screen.getByRole("heading", { name: "Ada User" }),
      screen.getByText("ada@example.com"),
      screen.getByText("Pending"),
      screen.getByRole("button", { name: "Actions" }),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(
        order[i - 1].compareDocumentPosition(order[i]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
