import type { ReactNode } from "react";
import { vi } from "vitest";

/**
 * The two Next.js seams a sweep test replaces (#5708, S19): the address and
 * the signed-in admin. Everything else on a swept page is the real code: the
 * real layouts, providers, frame, page and mock API.
 *
 * A sweep test file wires them with
 *   vi.mock("next/navigation", async () => (await import("./sweepMocks")).navigationMock);
 *   vi.mock("next-auth/react", async () => (await import("./sweepMocks")).nextAuthMock);
 * and `renderBuiltPage` points `sweepAddress` at the page it renders.
 */

/** The address the swept page is drawn at. */
export const sweepAddress: {
  pathname: string;
  search: string;
  params: Record<string, string>;
} = { pathname: "/", search: "", params: {} };

const router = {
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  prefetch: vi.fn(),
};

export const navigationMock = {
  usePathname: () => sweepAddress.pathname,
  useSearchParams: () => new URLSearchParams(sweepAddress.search),
  useParams: () => sweepAddress.params,
  useRouter: () => router,
  // A page that redirects or 404s at render did not draw: say so loudly.
  redirect: (to: string) => {
    throw new Error(`the page redirected to ${to}`);
  },
  notFound: () => {
    throw new Error("the page called notFound()");
  },
};

/**
 * A head-office Super Admin: the role that sees every control a page draws,
 * so the sweep names-checks the most controls.
 */
const session = {
  data: {
    user: {
      id: "a1",
      name: "admin",
      email: "admin@gogocash.co",
      role: "super_admin",
      apiRole: "superadmin",
      scope: { kind: "hq" },
      countrySet: "all",
    },
    expires: "2099-01-01T00:00:00.000Z",
  },
  status: "authenticated",
  update: vi.fn(),
} as const;

export const nextAuthMock = {
  useSession: () => session,
  signIn: vi.fn(),
  signOut: vi.fn(),
  SessionProvider: ({ children }: { children: ReactNode }) => children,
};

type MockApiCore = typeof import("@/lib/mockApiCore");

/**
 * The mock API answering as the signed-in admin above, as `/api/mock` does
 * with that session's role; the in-browser static path sends no role, so the
 * mock would otherwise answer every read as a viewer.
 */
export async function mockApiAsSessionRole(
  importOriginal: () => Promise<MockApiCore>,
): Promise<MockApiCore> {
  const actual = await importOriginal();
  return {
    ...actual,
    handleMockApiRequest: (input) =>
      actual.handleMockApiRequest({
        ...input,
        role: input.role ?? session.data.user.role,
      }),
  };
}
