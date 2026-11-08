// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  requestPasswordReset: vi.fn(),
  resetPassword: vi.fn(),
  acceptInvite: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("next-auth/react", () => ({ signIn: mocks.signIn }));

vi.mock("@/lib/api", () => ({
  apiClient: {
    requestPasswordReset: mocks.requestPasswordReset,
    resetPassword: mocks.resetPassword,
    acceptInvite: mocks.acceptInvite,
    login: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => mocks.search,
  redirect: vi.fn(),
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

import AcceptInviteRoute from "@/app/(full-width-pages)/(auth)/accept-invite/page";
import ForgotPasswordRoute from "@/app/(full-width-pages)/(auth)/forgot-password/page";
import ResetPasswordRoute from "@/app/(full-width-pages)/(auth)/reset-password/page";
import SignInRoute from "@/app/(full-width-pages)/(auth)/signin/page";

import AcceptInviteForm from "./AcceptInviteForm";
import ForgotPasswordForm from "./ForgotPasswordForm";
import ResetPasswordForm from "./ResetPasswordForm";
import SignInForm from "./SignInForm";

/**
 * The shared auth layout paints the ggc page colour on every auth route
 * (#5705, ux-audit P3-24), and the `auth` piece is off on every lane, so the
 * classic forms are what production serves. A TailAdmin part on that page
 * mixes two design systems: in dark mode a navy `gray-900` field on the
 * green-black page, in light mode a transparent field that turns page grey
 * (#5807 review round 1, F2). Every classic auth page, in every state, is
 * drawn from the ggc tokens only.
 */
const TAILADMIN_COLOUR =
  /^(?:bg|text|border|fill|stroke|ring|placeholder|outline|divide|accent)-(?:gray|blue|blue-light|white|black|red|green|amber|orange|brand|error|success|warning)(?:-|\/|$)/;
const TAILADMIN_SIZE = /^text-(?:xs|sm|base|lg|\d?xl|title-\w+|theme-\w+)$/;

/** Every class on the page that belongs to the TailAdmin look. */
function tailAdminClasses(root: ParentNode = document.body): string[] {
  const found = new Set<string>();
  for (const el of Array.from(root.querySelectorAll("[class]"))) {
    for (const word of (el.getAttribute("class") ?? "").split(/\s+/)) {
      // Drop variants (`dark:`, `hover:`, `focus:`) to judge the utility.
      const bare = word.slice(word.lastIndexOf(":") + 1);
      if (
        TAILADMIN_COLOUR.test(bare) ||
        TAILADMIN_SIZE.test(bare) ||
        bare.startsWith("shadow-theme")
      ) {
        found.add(word);
      }
    }
  }
  return [...found].sort();
}

/** Every field is the kit's field, on the ggc field colour. */
function expectGgcFields() {
  const fields = Array.from(
    document.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])'),
  );
  for (const field of fields) {
    expect([field.name || field.type, field.className]).toEqual([
      field.name || field.type,
      expect.stringContaining("bg-ggc-field"),
    ]);
  }
}

function setSearch(query: string) {
  mocks.search = new URLSearchParams(query);
}

afterEach(() => {
  cleanup();
  mocks.signIn.mockReset();
  mocks.requestPasswordReset.mockReset();
  mocks.resetPassword.mockReset();
  mocks.acceptInvite.mockReset();
  mocks.search = new URLSearchParams();
  vi.unstubAllEnvs();
});

describe("classic auth pages wear the ggc tokens in every state (#5807 review round 1, F2)", () => {
  it("Forgot password: the form, its failure and the sent line", async () => {
    const user = userEvent.setup();
    render(<ForgotPasswordForm />);
    expect(tailAdminClasses()).toEqual([]);
    expectGgcFields();
    const send = screen.getByRole("button", { name: "Send reset link" });
    expect(send.className).toContain("bg-ggc-accent");

    mocks.requestPasswordReset.mockRejectedValueOnce(new Error("down"));
    await user.type(screen.getByLabelText("Email"), "ops@gogocash.co");
    await user.click(send);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Could not send the reset email. Please try again.",
    );
    expect(tailAdminClasses()).toEqual([]);

    mocks.requestPasswordReset.mockResolvedValueOnce({ message: "Sent." });
    await user.click(send);
    expect(await screen.findByRole("status")).toHaveTextContent("Sent.");
    expect(tailAdminClasses()).toEqual([]);
  });

  it("Reset password: a broken link, the form, a refusal and the saved page", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<ResetPasswordForm />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Invalid reset link. Please request a new one.",
    );
    expect(tailAdminClasses()).toEqual([]);
    cleanup();

    setSearch("email=admin%40gogocash.co&token=reset-token");
    await act(async () => {
      render(<ResetPasswordForm />);
    });
    expect(tailAdminClasses()).toEqual([]);
    expectGgcFields();
    const save = screen.getByRole("button", { name: "Update password" });
    expect(save.className).toContain("bg-ggc-accent");

    await user.type(screen.getByLabelText("New password"), "password1");
    await user.type(screen.getByLabelText("Confirm password"), "password2");
    await user.click(save);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Passwords do not match.",
    );
    expect(tailAdminClasses()).toEqual([]);

    mocks.resetPassword.mockResolvedValueOnce({ message: "ok" });
    await user.clear(screen.getByLabelText("Confirm password"));
    await user.type(screen.getByLabelText("Confirm password"), "password1");
    await user.click(save);
    const go = await screen.findByRole("link", { name: "Go to sign in" });
    expect(go.className).toContain("bg-ggc-accent");
    expect(tailAdminClasses()).toEqual([]);
  });

  it("Accept invite: a broken link, the form, a refusal and the account page", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<AcceptInviteForm />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Invalid invitation link. Ask an admin to re-send your invite.",
    );
    expect(tailAdminClasses()).toEqual([]);
    cleanup();

    setSearch("email=new%40gogocash.co&token=invite-token");
    await act(async () => {
      render(<AcceptInviteForm />);
    });
    expect(tailAdminClasses()).toEqual([]);
    expectGgcFields();
    const create = screen.getByRole("button", { name: "Create account" });
    expect(create.className).toContain("bg-ggc-accent");

    // The server's words, as the form shows them (getApiErrorMessage).
    mocks.acceptInvite.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status: 400, data: { message: "Invitation expired." } },
    });
    await user.type(screen.getByLabelText("Password"), "password1");
    await user.type(screen.getByLabelText("Confirm password"), "password1");
    await user.click(create);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invitation expired.",
    );
    expect(tailAdminClasses()).toEqual([]);

    mocks.acceptInvite.mockResolvedValueOnce({ message: "ok" });
    await user.click(create);
    const go = await screen.findByRole("link", { name: "Go to sign in" });
    expect(go.className).toContain("bg-ggc-accent");
    expect(tailAdminClasses()).toEqual([]);
  });

  it("Sign in: the mock quick access box and a failure", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", undefined);
    vi.stubEnv("NODE_ENV", "development");
    const user = userEvent.setup();
    render(<SignInForm />);
    expect(
      screen.getByRole("button", { name: "Sign in with mock account" }),
    ).toBeInTheDocument();
    expect(tailAdminClasses()).toEqual([]);
    expectGgcFields();

    mocks.signIn.mockResolvedValueOnce({ error: "CredentialsSignin" });
    await user.click(
      screen.getByRole("button", { name: "Sign in with mock account" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Demo sign-in isn't available here.",
    );
    expect(tailAdminClasses()).toEqual([]);
  });

  /**
   * The loading line each classic route shows while the link's address is
   * read sits on the same ggc page.
   */
  it.each([
    ["sign in", SignInRoute],
    ["forgot password", ForgotPasswordRoute],
    ["reset password", ResetPasswordRoute],
    ["accept invite", AcceptInviteRoute],
  ] as const)("the %s route's loading line", async (_label, route) => {
    const page = await route({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    const suspense = findSuspense(page);
    if (!suspense) throw new Error("the route draws no Suspense");
    const { fallback } = suspense.props as { fallback: ReactNode };
    render(<>{fallback}</>);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(tailAdminClasses()).toEqual([]);
  });
});

function findSuspense(node: ReactNode): ReactElement | null {
  if (!isValidElement(node)) return null;
  if (node.type === Suspense) return node;
  const { children } = node.props as { children?: ReactNode };
  return findSuspense(children);
}

/**
 * The kit's field has no `:user-invalid` sync of its own; the classic forms
 * keep the one `InputField` gave them: a field the browser judges invalid
 * after the admin leaves it says so to a screen reader and draws the danger
 * border, and a fixed value clears both (#5807 review round 1, L2).
 */
describe("classic auth fields keep InputField's :user-invalid state (#5807 review round 1, L2)", () => {
  function judge(input: HTMLElement, invalid: boolean) {
    vi.spyOn(input, "matches").mockImplementation(
      (selector) => invalid && selector === ":user-invalid",
    );
  }

  it.each([
    ["sign in, Email", () => render(<SignInForm />), "Email"],
    ["sign in, Password", () => render(<SignInForm />), "Password"],
    ["forgot password, Email", () => render(<ForgotPasswordForm />), "Email"],
  ] as const)("%s", (_label, draw, label) => {
    draw();
    const input = screen.getByLabelText(label);
    expect(input).not.toHaveAttribute("aria-invalid");

    judge(input, true);
    fireEvent.blur(input);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.className).toContain("border-ggc-danger");

    judge(input, false);
    fireEvent.change(input, { target: { value: "ops@gogocash.co" } });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input.className).not.toContain("border-ggc-danger");
  });
});
