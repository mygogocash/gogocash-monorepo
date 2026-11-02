/**
 * Page 81 (#4333) behind the NEXT_PUBLIC_ADMIN_DESIGN_MIX piece `auth`.
 * Unset, the classic sign-in pages render as before. Set, the redesigned
 * pages render. /signup always redirects to /signin (invite only).
 */
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import SignInRoute from "@/app/(full-width-pages)/(auth)/signin/page";
import ForgotPasswordRoute from "@/app/(full-width-pages)/(auth)/forgot-password/page";
import ResetPasswordRoute from "@/app/(full-width-pages)/(auth)/reset-password/page";
import AcceptInviteRoute from "@/app/(full-width-pages)/(auth)/accept-invite/page";
import SignUpRemoved from "@/app/(full-width-pages)/(auth)/signup/page";
import SignInForm from "@/components/auth/SignInForm";
import ForgotPasswordForm from "@/components/auth/ForgotPasswordForm";
import ResetPasswordForm from "@/components/auth/ResetPasswordForm";
import AcceptInviteForm from "@/components/auth/AcceptInviteForm";

import SignInPage from "./SignInPage";
import ForgotPasswordPage from "./ForgotPasswordPage";
import ResetPasswordPage from "./ResetPasswordPage";
import AcceptInvitePage from "./AcceptInvitePage";

const redirectMock = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/navigation")>();
  return {
    ...actual,
    redirect: (...args: unknown[]) => redirectMock(...args),
    useSearchParams: () => new URLSearchParams(),
  };
});

function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode; fallback?: ReactNode };
  return findElement(p.children, type) ?? findElement(p.fallback, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
  redirectMock.mockReset();
});

const PIECE_ON = ["auth", "frame,auth", "all"];
const PIECE_OFF = ["", "frame", "frame,errors", "none,auth"];

describe("/signin: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then the redesigned 1A",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await SignInRoute(props);
      expect(isValidElement(page) && page.type).toBe(SignInPage);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, unchanged",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await SignInRoute(props);
      expect(isValidElement(page) && page.type).not.toBe(SignInPage);
      expect(findElement(page, SignInForm)).not.toBeNull();
    },
  );
});

describe("/forgot-password: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then the redesigned 2A",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await ForgotPasswordRoute(props);
      expect(isValidElement(page) && page.type).toBe(ForgotPasswordPage);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, unchanged",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await ForgotPasswordRoute(props);
      expect(isValidElement(page) && page.type).not.toBe(ForgotPasswordPage);
      expect(findElement(page, ForgotPasswordForm)).not.toBeNull();
    },
  );
});

describe("/reset-password: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then the redesigned 3A",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await ResetPasswordRoute(props);
      expect(isValidElement(page) && page.type).toBe(ResetPasswordPage);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, unchanged",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await ResetPasswordRoute(props);
      expect(isValidElement(page) && page.type).not.toBe(ResetPasswordPage);
      expect(findElement(page, ResetPasswordForm)).not.toBeNull();
    },
  );
});

describe("/accept-invite: the design-mix switch", () => {
  it.each(PIECE_ON)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j > then the redesigned 4A",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await AcceptInviteRoute(props);
      expect(isValidElement(page) && page.type).toBe(AcceptInvitePage);
    },
  );

  it.each(PIECE_OFF)(
    "given NEXT_PUBLIC_ADMIN_DESIGN_MIX=%j, the piece off > then the classic page, unchanged",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await AcceptInviteRoute(props);
      expect(isValidElement(page) && page.type).not.toBe(AcceptInvitePage);
      expect(findElement(page, AcceptInviteForm)).not.toBeNull();
    },
  );
});

describe("/signup: removed (invite only)", () => {
  it("given a visit > then it lands on sign in", async () => {
    redirectMock.mockImplementation(() => {
      throw new Error("NEXT_REDIRECT");
    });
    await expect(SignUpRemoved(props)).rejects.toThrow("NEXT_REDIRECT");
    expect(redirectMock).toHaveBeenCalledWith("/signin");
  });
});
