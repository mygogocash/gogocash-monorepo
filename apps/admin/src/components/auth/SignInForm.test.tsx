// @vitest-environment happy-dom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import SignInForm from "./SignInForm";

const authMock = vi.hoisted(() => ({
  signIn: vi.fn(),
  // What useSearchParams() returns; the callbackUrl table sets it per row.
  search: new URLSearchParams("callbackUrl=%2Fquest"),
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

describe("SignInForm", () => {
  const originalApiUrl = process.env.NEXT_PUBLIC_API_URL;

  afterEach(() => {
    cleanup();
    authMock.signIn.mockReset();
    // NODE_ENV now decides whether the mock shortcut is offered, so a stub
    // leaking out of one case would silently change what the next one renders.
    vi.unstubAllEnvs();
    if (originalApiUrl == null) {
      delete process.env.NEXT_PUBLIC_API_URL;
    } else {
      process.env.NEXT_PUBLIC_API_URL = originalApiUrl;
    }
  });

  it("given the admin sign-in page > then credentials fields are accessible and named", () => {
    render(<SignInForm />);

    expect(screen.getByLabelText(/^email/i)).toHaveAttribute("name", "email");
    // The field only accepts email (type="email" + API @IsEmail), so the
    // label must not promise username login (#374).
    expect(screen.queryByLabelText(/username/i)).toBeNull();
    expect(screen.getByLabelText(/^password/i)).toHaveAttribute(
      "name",
      "password",
    );
    expect(
      screen.getByRole("checkbox", { name: /keep me logged in/i }),
    ).toHaveAttribute("name", "remember");
  });

  // #5705 (ux-audit P3-24): the old TailAdmin look is gone. Both themes come
  // from the ggc tokens, so nothing here may name a gray, blue or white
  // utility, and the copy is calm (no exclamation mark).
  it("given the sign-in page > then it is drawn with ggc tokens only and says its line calmly", () => {
    const { container } = render(<SignInForm />);
    expect(screen.getByText("Use your email and password.")).toBeTruthy();
    expect(container.textContent).not.toMatch(/sign in!/i);
    const classes = Array.from(container.querySelectorAll("[class]"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(
      /(^|\s)(dark:)?(bg|text|border)-(gray|blue|white|black)(-|\s|$)/,
    );
    expect(classes).not.toMatch(/bg-blue-|text-gray-|bg-gray-|border-gray-/);
    expect(container.querySelector("input")?.className).toMatch(/ggc/);
    expect(screen.getByRole("button", { name: "Sign in" }).className).toMatch(
      /bg-ggc-accent/,
    );
  });

  // Sign in sits outside the frame, whose <main> every other page shares; with
  // the `auth` piece off (every lane today) this form is the page's only
  // content landmark (#5728 review, L3: the classic AuthShell's sibling).
  it("given the sign-in page > then it is the page's one main landmark, holding the title and the fields", () => {
    render(<SignInForm />);

    const [main, ...more] = screen.getAllByRole("main");
    expect(more).toEqual([]);
    expect(within(main).getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(within(main).getByLabelText(/^email/i)).toBeInTheDocument();
  });

  it("given the sign-in page > then the logo cannot render at its intrinsic 1024px size (#admin-signin-scroll)", () => {
    render(<SignInForm />);

    const logo = screen.getByRole("img", { name: "GoGoCash" });
    const mark = logo.querySelector("img");
    expect(mark).not.toBeNull();
    // CSS square (not w-auto + next/image) so Safari does not decode a 1x WebP
    // or honor an inline height that expands the 1024 source.
    expect(mark?.style.height).toBe("");
    expect(mark?.getAttribute("class")).toMatch(/(^|\s)h-12(\s|$)/);
    expect(mark?.getAttribute("class")).toMatch(/(^|\s)w-12(\s|$)/);
    expect(mark?.getAttribute("src")).toBe("/images/logo/go-bw.png");
    expect(mark?.getAttribute("src")).not.toMatch(/_next\/image/);
  });

  it("given quick access is clicked > then it submits local mock credentials", async () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    // The shortcut is only OFFERED where the mock password is actually
    // accepted, so this case must establish that environment to exercise it.
    vi.stubEnv("NODE_ENV", "development");
    authMock.signIn.mockResolvedValue({ ok: true });

    render(<SignInForm />);

    await userEvent.click(
      screen.getByRole("button", { name: /sign in with mock account/i }),
    );

    await waitFor(() => {
      expect(authMock.signIn).toHaveBeenCalledWith("credentials", {
        email: "admin@gogocash.co",
        password: "1234",
        redirect: false,
      });
    });
  });

  it("given mock quick access fails > then shows a plain demo-unavailable message that never leaks env vars", async () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    // The shortcut is only OFFERED where the mock password is actually
    // accepted, so this case must establish that environment to exercise it.
    vi.stubEnv("NODE_ENV", "development");
    authMock.signIn.mockResolvedValue({ error: "CredentialsSignin" });

    render(<SignInForm />);

    await userEvent.click(
      screen.getByRole("button", { name: /sign in with mock account/i }),
    );

    const message = await screen.findByText(
      "Demo sign-in isn't available here. Please sign in with your email and password.",
    );
    expect(message).toBeTruthy();
    expect(screen.queryByText(/ALLOW_MOCK_ADMIN_PASSWORD/)).toBeNull();
    expect(screen.queryByText(/development/)).toBeNull();
  });

  it("given sign in throws > then shows a plain, actionable error message", async () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    authMock.signIn.mockRejectedValue(new Error("boom"));

    render(<SignInForm />);

    await userEvent.type(screen.getByLabelText(/^email/i), "admin@gogocash.co");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    const message = await screen.findByText(
      "Something went wrong during sign in. Please try again.",
    );
    expect(message).toBeTruthy();
    // Announced as it arrives (#5807 review round 1, L1).
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Something went wrong during sign in. Please try again.",
    );
  });

  // #5807 review round 1, L3: the classic form draws the redesigned page's
  // parts, so it reads the same (sentence-case title, 36px kit field) and
  // its show and hide button is the kit's 32px target, not the 20px icon.
  it("given the sign-in page > then show password is a 32px target and the form uses the redesigned page's parts", async () => {
    render(<SignInForm />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Sign in" }),
    ).toBeInTheDocument();
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("type", "password");
    expect(password.className).toMatch(/(^|\s)h-9(\s|$)/);
    expect(screen.getByLabelText("Email").className).toMatch(/(^|\s)h-9(\s|$)/);
    const eye = screen.getByRole("button", { name: "Show password" });
    expect(eye.className).toMatch(/(^|\s)h-8(\s|$)/);
    expect(eye.className).toMatch(/(^|\s)w-8(\s|$)/);

    await userEvent.click(eye);
    expect(password).toHaveAttribute("type", "text");
    expect(
      screen.getByRole("button", { name: "Hide password" }),
    ).toBeInTheDocument();
  });

  it('given "Keep me logged in" is checked > then signIn receives rememberMe "true"', async () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    authMock.signIn.mockResolvedValue({ ok: false });

    render(<SignInForm />);
    await userEvent.type(screen.getByLabelText(/^email/i), "admin@gogocash.co");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret");
    await userEvent.click(screen.getByText("Keep me logged in"));
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(authMock.signIn).toHaveBeenCalledWith(
      "credentials",
      expect.objectContaining({ rememberMe: "true" }),
    );
  });

  it('given "Keep me logged in" is unchecked > then signIn receives rememberMe "false"', async () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    authMock.signIn.mockResolvedValue({ ok: false });

    render(<SignInForm />);
    await userEvent.type(screen.getByLabelText(/^email/i), "admin@gogocash.co");
    await userEvent.type(screen.getByLabelText(/^password/i), "secret");
    await userEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

    expect(authMock.signIn).toHaveBeenCalledWith(
      "credentials",
      expect.objectContaining({ rememberMe: "false" }),
    );
  });

  it("given a real API is configured > then mock quick access is hidden", () => {
    process.env.NEXT_PUBLIC_API_URL = "https://api.gogocash.co";

    render(<SignInForm />);

    expect(
      screen.queryByRole("button", { name: /sign in with mock account/i }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /^sign in$/i })).toBeTruthy();
  });

  it("given a whitespace-only API URL > then mock quick access stays visible", () => {
    process.env.NEXT_PUBLIC_API_URL = "   ";
    // A whitespace URL is "unconfigured", which is the point of this case. The
    // dev environment is what makes the mock password ACCEPTED, and the button
    // may only appear when it would be — see the test below.
    vi.stubEnv("NODE_ENV", "development");

    render(<SignInForm />);

    expect(
      screen.getByRole("button", { name: /sign in with mock account/i }),
    ).toBeTruthy();

    vi.unstubAllEnvs();
  });

  /**
   * The button offered a sign-in the server then refused.
   *
   * Visibility asked only "is the API unconfigured?", while
   * `isMockAdminPasswordAllowed` — which actually decides whether `1234` is
   * accepted — additionally requires development mode or a deliberate opt-in.
   * Run a production build with no API URL and the operator gets a button that
   * cannot work, with no error explaining why. Same failure shape as the quest
   * screens: what is offered and what is permitted decided separately.
   */
  it("given no API URL outside development > then mock quick access is hidden", () => {
    delete process.env.NEXT_PUBLIC_API_URL;
    vi.stubEnv("NODE_ENV", "production");

    render(<SignInForm />);

    expect(
      screen.queryByRole("button", { name: /sign in with mock account/i }),
    ).toBeNull();
    // The real credentials form must still be offered — hiding the shortcut
    // must never leave the page with no way in.
    expect(screen.getByRole("button", { name: /^sign in$/i })).toBeTruthy();

    vi.unstubAllEnvs();
  });
});

/**
 * The callbackUrl table from redesign/auth/SignInPage.test.tsx (#5109), run
 * on this classic form, the one production serves (#5148). After sign-in the
 * browser goes to a same-site path only, from the credentials form and from
 * quick access. Control and blank characters are built from their code
 * points, never written literally. A percent-encoded slash is part of the
 * path to a browser, so `/%2Fevil.com` stays on this site and is kept as it
 * is: that row fails if the form or the helper decodes the callback after
 * checking it, which would turn it into `//evil.com`. A dot segment before
 * `//` (`/.//evil.com`, `/..//evil.com`) is a same-site path too, kept as
 * it came: those rows fail if the path is normalised after the check, which
 * would also turn it into `//evil.com`.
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

describe("SignInForm callbackUrl (#5148)", () => {
  const defaultSearch = authMock.search;
  let restoreLocation: (() => void) | undefined;

  afterEach(() => {
    restoreLocation?.();
    restoreLocation = undefined;
    cleanup();
    authMock.signIn.mockReset();
    authMock.search = defaultSearch;
    vi.unstubAllEnvs();
  });

  /**
   * Swaps window.location so a redirect is recorded, not followed (the
   * pattern in redesign/auth/SignInPage.test.tsx). The href setter, assign
   * and replace each get a spy, so a redirect by any of the three is seen.
   * Each test installs it before render, so a redirect on page load is
   * recorded too. The form has no router; next/navigation is mocked with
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
      render(<SignInForm />);
      await user.type(screen.getByLabelText(/^email/i), "admin@gogocash.co");
      await user.type(screen.getByLabelText(/^password/i), "secret");
      await user.click(screen.getByRole("button", { name: /^sign in$/i }));
      await waitFor(() => expect(hrefSet).toHaveBeenCalledWith(expected));
      expect(hrefSet).toHaveBeenCalledTimes(1);
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  it.each(CALLBACKS)(
    "quick access, callbackUrl %s > after sign-in the browser goes to %s",
    async (_label, expected, raw) => {
      // Quick access is offered only with no API URL, in development or a
      // Firebase static build; these rows use development.
      vi.stubEnv("NEXT_PUBLIC_API_URL", undefined);
      vi.stubEnv("NODE_ENV", "development");
      const user = userEvent.setup();
      authMock.signIn.mockResolvedValue({ ok: true });
      authMock.search = new URLSearchParams([["callbackUrl", raw]]);
      const { hrefSet, assign, replace } = recordRedirect();
      render(<SignInForm />);
      await user.click(
        screen.getByRole("button", { name: /sign in with mock account/i }),
      );
      await waitFor(() => expect(hrefSet).toHaveBeenCalledWith(expected));
      expect(hrefSet).toHaveBeenCalledTimes(1);
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );

  /**
   * "After sign-in" is part of the rule: a refused, empty or failed answer
   * never moves the browser, and nothing moves it while the answer is still
   * on its way. The callbackUrl is the default same-site `/quest`, so a
   * redirect would be recorded.
   */
  it.each(REFUSALS)(
    "sign-in %s > the browser stays on the sign-in page",
    async (_label, settle) => {
      const user = userEvent.setup();
      const pending = holdSignIn();
      const { hrefSet, assign, replace } = recordRedirect();
      render(<SignInForm />);
      await user.type(screen.getByLabelText(/^email/i), "admin@gogocash.co");
      await user.type(screen.getByLabelText(/^password/i), "secret");
      const submit = screen.getByRole("button", { name: /^sign in$/i });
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

  it.each(REFUSALS)(
    "quick access, sign-in %s > the browser stays on the sign-in page",
    async (_label, settle) => {
      vi.stubEnv("NEXT_PUBLIC_API_URL", undefined);
      vi.stubEnv("NODE_ENV", "development");
      const user = userEvent.setup();
      const pending = holdSignIn();
      const { hrefSet, assign, replace } = recordRedirect();
      render(<SignInForm />);
      const quick = screen.getByRole("button", {
        name: /sign in with mock account/i,
      });
      await user.click(quick);
      await waitFor(() => expect(quick).toBeDisabled());
      await act(async () => settle(pending));
      await waitFor(() => expect(quick).toBeEnabled());
      expect(authMock.signIn).toHaveBeenCalledTimes(1);
      expect(hrefSet).not.toHaveBeenCalled();
      expect(assign).not.toHaveBeenCalled();
      expect(replace).not.toHaveBeenCalled();
    },
  );
});
