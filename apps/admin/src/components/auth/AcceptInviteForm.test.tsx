// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.hoisted(() => ({
  acceptInvite: vi.fn(),
  search: new URLSearchParams(),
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

import AcceptInviteForm from "./AcceptInviteForm";

/** The classic page's broken-link words (AcceptInviteForm.tsx). */
const INVALID_INVITE_LINK =
  "Invalid invitation link. Ask an admin to re-send your invite.";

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

/**
 * The classic accept-invite page, which production serves while the `auth`
 * design-mix piece is off. The link's email is shown, used for the display
 * name hint and sent only when it is a plain address (#5109).
 */
describe("AcceptInviteForm link email check (#5109)", () => {
  afterEach(() => {
    cleanup();
    apiMock.acceptInvite.mockReset();
  });

  it("a plain link email > named in the subtitle and the display name hint, and sent as is", async () => {
    const user = userEvent.setup();
    apiMock.search = new URLSearchParams(
      "email=new%40gogocash.co&token=invite-token",
    );
    apiMock.acceptInvite.mockResolvedValue({ message: "ok" });
    await act(async () => {
      render(<AcceptInviteForm />);
    });
    expect(
      screen.getByText("Set up your admin account for new@gogocash.co."),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText("new")).toBeInTheDocument();
    // The password fields are the redesign's, each named by its label.
    const passwords = document.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(passwords).toHaveLength(2);
    await user.type(screen.getByLabelText("Password"), "password1");
    await user.type(screen.getByLabelText("Confirm password"), "password1");
    await user.click(screen.getByRole("button", { name: "Create account" }));
    expect(
      await screen.findByRole("heading", { name: "Account created" }),
    ).toBeInTheDocument();
    expect(apiMock.acceptInvite).toHaveBeenCalledWith({
      email: "new@gogocash.co",
      token: "invite-token",
      password: "password1",
      username: undefined,
    });
  });

  it.each(CRAFTED_EMAILS)(
    "%s in the link email > Invalid invitation link, nothing shown",
    async (_label, email, word) => {
      apiMock.search = new URLSearchParams([
        ["token", "invite-token"],
        ["email", email],
      ]);
      await act(async () => {
        render(<AcceptInviteForm />);
      });
      expect(screen.getByText(INVALID_INVITE_LINK)).toBeInTheDocument();
      expect(document.querySelector("form")).toBeNull();
      expect(document.querySelector("input")).toBeNull();
      expect(document.body.textContent).not.toContain(email);
      expect(document.body.textContent).not.toContain(word);
      expect(document.querySelector("img[src='x']")).toBeNull();
      expect(apiMock.acceptInvite).not.toHaveBeenCalled();
    },
  );
});
