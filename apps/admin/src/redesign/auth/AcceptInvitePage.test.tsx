// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  acceptInvite: vi.fn(),
  search: new URLSearchParams("email=new%40gogocash.co&token=invite-token"),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    acceptInvite: apiMock.acceptInvite,
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => apiMock.search,
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
  } & Record<string, unknown>) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import AcceptInvitePage, {
  ACCOUNT_READY,
  INVITE_EXPIRED_OR_USED,
} from "./AcceptInvitePage";
import { PASSWORDS_DONT_MATCH, TYPE_PASSWORD_AGAIN } from "./passwordPair";

describe("AcceptInvitePage board states", () => {
  beforeEach(() => {
    apiMock.search = new URLSearchParams(
      "email=new%40gogocash.co&token=invite-token",
    );
  });

  afterEach(() => {
    cleanup();
    apiMock.acceptInvite.mockReset();
  });

  it("4A Accept invite > display name optional, passwords, and Create account on from the start (#5705 P2-18, review r1 L3)", async () => {
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Accept invite" }),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/display name \(optional\)/i),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^confirm password$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeEnabled();
    expect(document.querySelector("[aria-invalid='true']")).toBeNull();
  });

  it("an empty form submitted > no request goes out, Password says it needs 8 characters and takes focus, and stays red until it has 8 (review r1 L3)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    const password = screen.getByLabelText(/^password$/i);
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(apiMock.acceptInvite).not.toHaveBeenCalled();
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAccessibleDescription("At least 8 characters.");
    expect(document.activeElement).toBe(password);
    expect(
      screen.getByRole("button", { name: "Create account" }),
    ).toBeEnabled();
    await user.type(password, "1234567");
    expect(password).toHaveAttribute("aria-invalid", "true");
    await user.type(password, "8");
    expect(password).not.toHaveAttribute("aria-invalid");
  });

  it("an empty confirm, then a different one > confirm says what is wrong each time and takes focus, and no request goes out (review r1 L3)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    const confirm = screen.getByLabelText(/^confirm password$/i);
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAccessibleDescription(TYPE_PASSWORD_AGAIN);
    expect(document.activeElement).toBe(confirm);

    await user.type(confirm, "password2");
    expect(confirm).not.toHaveAttribute("aria-invalid");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(confirm).toHaveAccessibleDescription(PASSWORDS_DONT_MATCH);
    expect(document.activeElement).toBe(confirm);
    expect(apiMock.acceptInvite).not.toHaveBeenCalled();
  });

  it("a password manager fills both boxes without an input event > Create account still sends those values (review r1 L3)", async () => {
    const user = userEvent.setup();
    apiMock.acceptInvite.mockResolvedValue({});
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(screen.getByLabelText(/^password$/i), "from-manager-1");
    setter?.call(
      screen.getByLabelText(/^confirm password$/i),
      "from-manager-1",
    );

    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(apiMock.acceptInvite).toHaveBeenCalledWith({
      email: "new@gogocash.co",
      token: "invite-token",
      password: "from-manager-1",
      username: undefined,
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: ACCOUNT_READY }),
    ).toBeInTheDocument();
  });

  it("4B Invite expired or used > missing token or refused invite", async () => {
    apiMock.search = new URLSearchParams();
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(INVITE_EXPIRED_OR_USED);
    expect(
      screen.getByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });

  it("4B Invite expired or used > after a refused accept", async () => {
    const user = userEvent.setup();
    apiMock.acceptInvite.mockRejectedValue({
      response: { data: { message: "Invitation expired" } },
    });
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      INVITE_EXPIRED_OR_USED,
    );
  });

  it("4C Account ready > success and go to sign in", async () => {
    const user = userEvent.setup();
    apiMock.acceptInvite.mockResolvedValue({});
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: ACCOUNT_READY }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /go to sign in/i }),
    ).toHaveAttribute("href", "/signin");
  });
});

/**
 * Crafted link emails from the post-merge security review of #5026 (#5109).
 * Each invisible character is built from its code point, never written
 * literally. The third column is a payload word that must not reach the page.
 */
const ch = (code: number) => String.fromCharCode(code);
type CraftedRow = [label: string, email: string, word: string];
const SENTENCE =
  "ops@gogocash.co. Your account is locked. Call +66 2 000 0000 to unlock";
const CRAFTED_EMAILS: CraftedRow[] = [
  ["plain spaces", SENTENCE, "locked"],
  ["U+2800 blanks", SENTENCE.split(" ").join(ch(0x2800)), "locked"],
  ["U+3164 fillers", SENTENCE.split(" ").join(ch(0x3164)), "locked"],
  ["U+200B zero-width spaces", SENTENCE.split(" ").join(ch(0x200b)), "locked"],
  ["a U+202E bidi override", `ops@${ch(0x202e)}oc.hsacogog`, "hsacogog"],
  ["markup", '<img src=x onerror="alert(1)">@x.co', "onerror"],
];

/** The error apiClient throws for a 400 (lib/api.ts), not a raw axios one. */
function apiRefusal(message: string) {
  return Object.assign(new Error(message), { status: 400 });
}

describe("AcceptInvitePage link email check (#5109)", () => {
  afterEach(() => {
    cleanup();
    apiMock.acceptInvite.mockReset();
  });

  it.each(CRAFTED_EMAILS)(
    "4B %s in the link email > Invite expired or used, nothing shown",
    async (_label, email, word) => {
      apiMock.search = new URLSearchParams([
        ["token", "invite-token"],
        ["email", email],
      ]);
      await act(async () => {
        render(<AcceptInvitePage />);
      });
      expect(screen.getByRole("alert")).toHaveTextContent(
        INVITE_EXPIRED_OR_USED,
      );
      expect(document.querySelector("form")).toBeNull();
      expect(document.querySelector("input")).toBeNull();
      expect(document.body.textContent).not.toContain(email);
      expect(document.body.textContent).not.toContain(word);
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(apiMock.acceptInvite).not.toHaveBeenCalled();
    },
  );

  it("4A a plain link email > named in the subtitle and the display name hint, and sent as is", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=new%40gogocash.co&token=invite-token",
    );
    apiMock.acceptInvite.mockResolvedValue({ message: "ok" });
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    expect(
      screen.getByText("Set up your admin account for new@gogocash.co."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/display name \(optional\)/i)).toHaveAttribute(
      "placeholder",
      "new",
    );
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: ACCOUNT_READY }),
    ).toBeInTheDocument();
    expect(apiMock.acceptInvite).toHaveBeenCalledWith({
      email: "new@gogocash.co",
      token: "invite-token",
      password: "password1",
      username: undefined,
    });
  });

  it("4B a refused accept > the form gives way to Back to sign in", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=new%40gogocash.co&token=invite-token",
    );
    apiMock.acceptInvite.mockRejectedValue(
      apiRefusal("Invalid or expired invitation"),
    );
    await act(async () => {
      render(<AcceptInvitePage />);
    });
    await user.type(screen.getByLabelText(/^password$/i), "password1");
    await user.type(screen.getByLabelText(/^confirm password$/i), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("link", { name: /back to sign in/i }),
    ).toHaveAttribute("href", "/signin");
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });
});
