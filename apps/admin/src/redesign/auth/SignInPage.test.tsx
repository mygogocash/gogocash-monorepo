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

  it("1A Sign in > email, password, keep me signed in, forgot password, and Sign in on from the start (#5705 P2-18)", async () => {
    await act(async () => {
      render(<SignInPage />);
    });

    expect(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Use your email and password."),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", { name: /keep me signed in/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /forgot password\?/i }),
    ).toHaveAttribute("href", "/forgot-password");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(document.querySelector("[aria-invalid='true']")).toBeNull();
  });

  it("an empty form submitted > no request goes out, and each empty field says what to type (#5705 P2-18)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<SignInPage />);
    });

    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(authMock.signIn).not.toHaveBeenCalled();
    const email = screen.getByLabelText(/^email$/i);
    const password = screen.getByLabelText(/^password$/i);
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(password).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Type your email.")).toBeInTheDocument();
    expect(screen.getByText("Type your password.")).toBeInTheDocument();
    // Focus goes to the first field that needs an answer.
    expect(document.activeElement).toBe(email);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("only the password empty > only the password is flagged, and typing clears its line", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<SignInPage />);
    });
    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(authMock.signIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/^email$/i)).not.toHaveAttribute(
      "aria-invalid",
    );
    expect(screen.getByLabelText(/^password$/i)).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(document.activeElement).toBe(screen.getByLabelText(/^password$/i));
    await user.type(screen.getByLabelText(/^password$/i), "x");
    expect(screen.queryByText("Type your password.")).toBeNull();
  });

  it("a password manager fills both boxes without an input event > Sign in still signs in with those values (#5705 P2-18)", async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({ ok: false });
    await act(async () => {
      render(<SignInPage />);
    });
    const fill = (input: HTMLElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(input, value);
    };
    fill(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    fill(screen.getByLabelText(/^password$/i), "from-manager");

    await user.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() =>
      expect(authMock.signIn).toHaveBeenCalledWith(
        "credentials",
        expect.objectContaining({
          email: "admin@gogocash.co",
          password: "from-manager",
        }),
      ),
    );
    expect(screen.queryByText("Type your email.")).toBeNull();
  });

  it("a password manager fill, then a refusal > the boxes keep the filled values after the page draws again (review r1 L2)", async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({
      ok: false,
      error: "CredentialsSignin",
    });
    await act(async () => {
      render(<SignInPage />);
    });
    const email = screen.getByLabelText(/^email$/i);
    const password = screen.getByLabelText(/^password$/i);
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(email, "admin@gogocash.co");
    setter?.call(password, "from-manager");

    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      WRONG_EMAIL_OR_PASSWORD,
    );
    expect(email).toHaveValue("admin@gogocash.co");
    expect(password).toHaveValue("from-manager");
  });

  it("a refusal, then an empty email submitted > the old server words go, and only the field's words show (review r1 L2)", async () => {
    const user = userEvent.setup();
    authMock.signIn.mockResolvedValue({
      ok: false,
      error: "CredentialsSignin",
    });
    await act(async () => {
      render(<SignInPage />);
    });
    const email = screen.getByLabelText(/^email$/i);
    await user.type(email, "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "wrong-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      WRONG_EMAIL_OR_PASSWORD,
    );

    await user.clear(email);
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(WRONG_EMAIL_OR_PASSWORD)).toBeNull();
    expect(screen.getByText("Type your email.")).toBeInTheDocument();
    expect(authMock.signIn).toHaveBeenCalledTimes(1);
  });

  it("an email of only spaces > no request goes out and the email says what to type (review r1 L2)", async () => {
    const user = userEvent.setup();
    await act(async () => {
      render(<SignInPage />);
    });
    const email = screen.getByLabelText(/^email$/i);
    await user.type(email, "   ");
    await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(authMock.signIn).not.toHaveBeenCalled();
    expect(email).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Type your email.")).toBeInTheDocument();
    expect(document.activeElement).toBe(email);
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
 * code points, never written literally. A percent-encoded slash is part of
 * the path to a browser, so `/%2Fevil.com` stays on this site and is kept as
 * it is: that row fails if the page or the helper decodes the callback after
 * checking it, which would turn it into `//evil.com`. A dot segment before
 * `//` (`/.//evil.com`, `/..//evil.com`) is a same-site path too, kept as
 * it came: those rows fail if the path is normalised after the check, which
 * would also turn it into `//evil.com`. The table is the same as the
 * classic form's in components/auth/SignInForm.test.tsx (#5148).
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
  ["with a percent-encoded second slash", "/%2Fevil.com", "/%2Fevil.com"],
  ["with a dot segment before //", "/.//evil.com", "/.//evil.com"],
  ["with a dot-dot segment before //", "/..//evil.com", "/..//evil.com"],
  ["a same-site path with a query", SAME_SITE, SAME_SITE],
];

/**
 * What NextAuth's signIn answers, held open until the test settles it, so a
 * test can see the sign-in screen while the request is still in flight.
 */
type SignInAnswer = { ok?: boolean; error?: string } | undefined;
type PendingSignIn = {
  resolve: (answer: SignInAnswer) => void;
  reject: (error: Error) => void;
};
function holdSignIn(): PendingSignIn {
  let pending!: PendingSignIn;
  authMock.signIn.mockReturnValue(
    new Promise<SignInAnswer>((resolve, reject) => {
      pending = { resolve, reject };
    }),
  );
  return pending;
}
type RefusalRow = [label: string, settle: (pending: PendingSignIn) => void];
const REFUSALS: RefusalRow[] = [
  [
    "refuses the password",
    (p) => p.resolve({ ok: false, error: "CredentialsSignin" }),
  ],
  ["answers not ok with no error", (p) => p.resolve({ ok: false })],
  ["gives no answer", (p) => p.resolve(undefined)],
  ["throws", (p) => p.reject(new Error("network down"))],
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
   * Swaps window.location so a redirect is recorded, not followed (the
   * pattern in AccountSettingsPage.test.tsx). The href setter, assign and
   * replace each get a spy, so a redirect by any of the three is seen. Each
   * test installs it before render, so a redirect on page load is recorded
   * too. The page has no router; next/navigation is mocked with
   * useSearchParams only, so a useRouter call fails every render.
   */
  function recordRedirect() {
    const original = window.location;
    const hrefSet = vi.fn();
    const assign = vi.fn();
    const replace = vi.fn();
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, href: "", assign, replace },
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
    return { hrefSet, assign, replace };
  }

  it.each(CALLBACKS)(
    "callbackUrl %s > after sign-in the browser goes to %s",
    async (_label, expected, raw) => {
      const user = userEvent.setup();
      authMock.signIn.mockResolvedValue({ ok: true });
      authMock.search = new URLSearchParams([["callbackUrl", raw]]);
      const { hrefSet, assign, replace } = recordRedirect();
      await act(async () => {
        render(<SignInPage />);
      });
      await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
      await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      await waitFor(() => expect(hrefSet).toHaveBeenCalledWith(expected));
      expect(hrefSet).toHaveBeenCalledTimes(1);
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  /**
   * "After sign-in" is part of the rule: a refused, empty or failed answer
   * never moves the browser, and nothing moves it while the answer is still
   * on its way. A redirect would go to /dashboard and be recorded.
   */
  it.each(REFUSALS)(
    "sign-in %s > the browser stays on the sign-in page",
    async (_label, settle) => {
      const user = userEvent.setup();
      const pending = holdSignIn();
      const { hrefSet, assign, replace } = recordRedirect();
      await act(async () => {
        render(<SignInPage />);
      });
      await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
      await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
      const submit = screen.getByRole("button", { name: "Sign in" });
      await user.click(submit);
      await waitFor(() => expect(submit).toBeDisabled());
      await act(async () => settle(pending));
      await waitFor(() => expect(submit).toBeEnabled());
      expect(authMock.signIn).toHaveBeenCalledTimes(1);
      expect(hrefSet).not.toHaveBeenCalled();
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  /** #5710 E1: no "Something went wrong" anywhere in the redesign. */
  it("sign-in throws > says no answer came back, in plain words", async () => {
    const user = userEvent.setup();
    authMock.signIn.mockRejectedValue(new Error("network down"));
    recordRedirect();
    await act(async () => {
      render(<SignInPage />);
    });
    await user.type(screen.getByLabelText(/^email$/i), "admin@gogocash.co");
    await user.type(screen.getByLabelText(/^password$/i), "secret-pass");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(
        screen.getByText(
          "Not signed in: no answer came back. Check your connection and try again.",
        ),
      ).toBeInTheDocument(),
    );
    expect(document.body.textContent).not.toMatch(/something went wrong/i);
    expect(document.body.textContent).not.toContain("network down");
  });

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

  it("sso_error=not_whitelisted > shows strict whitelist refusal, hides password form, and links Access logout", async () => {
    authMock.search = new URLSearchParams([["sso_error", "not_whitelisted"]]);
    await act(async () => {
      render(<SignInPage />);
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Access not granted" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      /not whitelisted for GoGoCash Admin/i,
    );
    expect(
      screen.getByRole("link", { name: /switch google account/i }),
    ).toHaveAttribute("href", "/cdn-cgi/access/logout");
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  it("sso_error=access_failed > shows verification error with retry and switch account links", async () => {
    authMock.search = new URLSearchParams([["sso_error", "access_failed"]]);
    await act(async () => {
      render(<SignInPage />);
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Could not verify your Google or Passkey session/i,
    );
    expect(
      screen.getByRole("link", { name: /retry sign-in/i }),
    ).toHaveAttribute("href", "/api/auth/access-sso");
    expect(
      screen.getByRole("link", { name: /switch account/i }),
    ).toHaveAttribute("href", "/cdn-cgi/access/logout");
  });
});
