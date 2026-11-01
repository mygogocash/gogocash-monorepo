// @vitest-environment happy-dom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => ({
  signIn: vi.fn(),
  search: new URLSearchParams(),
}));

vi.mock("next-auth/react", () => ({
  signIn: authMock.signIn,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => authMock.search,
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

import SignInPage, {
  PASSWORD_CHANGED_PARAM,
  PASSWORD_CHANGED_VALUE,
  WRONG_EMAIL_OR_PASSWORD,
} from "./SignInPage";

describe("SignInPage board states", () => {
  afterEach(() => {
    cleanup();
    authMock.signIn.mockReset();
    authMock.search = new URLSearchParams();
    vi.unstubAllEnvs();
  });

  it("1A Sign in > email, password, keep me signed in, forgot password, Sign in off until filled", async () => {
    await act(async () => {
      render(<SignInPage />);
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Enter your email and password to sign in!"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /keep me signed in/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /forgot password\?/i }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });

  it("1B Wrong email or password > shows the drawn words", async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({
      ok: false,
      error: "CredentialsSignin",
    });
    await act(async () => {
      render(<SignInPage />);
    });

    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "wrong-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      WRONG_EMAIL_OR_PASSWORD,
    );
  });

  it("1C Signing in > the button reads Signing in while the request is open", async () => {
    const user = userEvent.setup();
    let finish!: (value: { ok: boolean }) => void;
    authMock.signIn.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await act(async () => {
      render(<SignInPage />);
    });

    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(
      await screen.findByRole("button", { name: "Signing in" }),
    ).toBeDisabled();
    finish({ ok: true });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Signing in" })).toBeNull(),
    );
  });

  it("Password changed > green line only for passwordChanged=1", async () => {
    authMock.search = new URLSearchParams(
      `${PASSWORD_CHANGED_PARAM}=${PASSWORD_CHANGED_VALUE}`,
    );
    await act(async () => {
      render(<SignInPage />);
    });
    expect(screen.getByRole("status")).toHaveTextContent("Password changed");
  });

  it("Password changed > free-form address words do not show the line", async () => {
    authMock.search = new URLSearchParams("passwordChanged=yes");
    await act(async () => {
      render(<SignInPage />);
    });
    expect(screen.queryByText("Password changed")).toBeNull();
  });

  it("public page > no decision or edit control beyond sign in", async () => {
    await act(async () => {
      render(<SignInPage />);
    });
    expect(
      screen.queryByRole("button", { name: /approve|reject|save/i }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });
});

/**
 * Sign-in safety rules (#5109): after sign-in the browser goes to a same-site
 * path only, Keep me signed in decides rememberMe, and nothing from the
 * address becomes markup. Control and blank characters are built from their
 * code points, never written literally.
 */
const ch = (code: number) => String.fromCharCode(code);
const MARKUP = '<img src=x onerror="alert(1)">';
const SAME_SITE = "/quest?status=pending_review";
type CallbackRow = [label: string, expected: string, raw: string];
const CALLBACKS: CallbackRow[] = [
  ["//evil.com", "/dashboard", "//evil.com"],
  ["with a backslash", "/dashboard", "/\\evil.com"],
  ["https://evil.com", "/dashboard", "https://evil.com"],
  ["with a TAB between the slashes", "/dashboard", `/${ch(9)}/evil.com`],
  ["with a U+3000 space before //", "/dashboard", `${ch(0x3000)}//evil.com`],
  ["javascript:alert(1)", "/dashboard", "javascript:alert(1)"],
  ["holding markup", "/dashboard", MARKUP],
  ["a same-site path with a query", SAME_SITE, SAME_SITE],
];

describe("SignInPage safety rules (#5109)", () => {
  let restoreLocation: (() => void) | undefined;

  afterEach(() => {
    restoreLocation?.();
    restoreLocation = undefined;
    cleanup();
    authMock.signIn.mockReset();
    authMock.search = new URLSearchParams();
  });

  /**
   * Swaps window.location so the redirect is recorded, not followed (the
   * pattern in AccountSettingsPage.test.tsx).
   */
  function recordRedirect() {
    const original = window.location;
    const hrefSet = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, href: "" },
    });
    Object.defineProperty(window.location, "href", {
      configurable: true,
      set: hrefSet,
      get: () => "",
    });
    restoreLocation = () => {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });
    };
    return hrefSet;
  }

  it.each(CALLBACKS)(
    "callbackUrl %s > after sign-in the browser goes to %s",
    async (_label, expected, raw) => {
      const user = userEvent.setup();
      authMock.signIn.mockResolvedValue({ ok: true });
      authMock.search = new URLSearchParams([["callbackUrl", raw]]);
      await act(async () => {
        render(<SignInPage />);
      });
      await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
      await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
      const hrefSet = recordRedirect();
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() => expect(hrefSet).toHaveBeenCalledWith(expected));
      expect(hrefSet).toHaveBeenCalledTimes(1);
    },
  );

  it('Keep me signed in unticked > signIn gets rememberMe "false"', async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({ ok: false });
    await act(async () => {
      render(<SignInPage />);
    });
    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(authMock.signIn).toHaveBeenCalledWith(
        "credentials",
        expect.objectContaining({ rememberMe: "false" }),
      ),
    );
  });

  it('Keep me signed in ticked > signIn gets rememberMe "true"', async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({ ok: false });
    await act(async () => {
      render(<SignInPage />);
    });
    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
    await user.click(
      screen.getByRole("checkbox", { name: /keep me signed in/i }),
    );
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(authMock.signIn).toHaveBeenCalledWith(
        "credentials",
        expect.objectContaining({ rememberMe: "true" }),
      ),
    );
  });

  it("Password changed > markup in the marker shows no line and makes no element", async () => {
    authMock.search = new URLSearchParams([[PASSWORD_CHANGED_PARAM, MARKUP]]);
    await act(async () => {
      render(<SignInPage />);
    });
    expect(screen.queryByText("Password changed")).toBeNull();
    expect(document.querySelector("img[src='x']")).toBeNull();
    expect(document.body.textContent).not.toContain("onerror");
  });
});
