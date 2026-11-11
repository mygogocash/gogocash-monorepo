import { createContext, type ReactNode } from "react";
import { vi } from "vitest";

/**
 * The seams a sweep test replaces (#5708, S19): the address, the signed-in
 * admin, and the role the in-process mock API answers as. Everything else on
 * a swept page is the real code: the real layouts, providers, frame, page and
 * mock API.
 *
 * A sweep test file wires them with
 *   vi.mock("next/navigation", async () => (await import("./sweepMocks")).navigationMock);
 *   vi.mock("next-auth/react", async () => (await import("./sweepMocks")).nextAuthMock);
 *   vi.mock("@/lib/inProcessMockApi", async (importOriginal) =>
 *     (await import("./sweepMocks")).inProcessMockApiAsSession(importOriginal));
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
  // The shell reads the session context itself (`useReportAdmin`, shared by
  // "Report this problem" and the WebMCP root, #5710 E6), and a mock without
  // the export throws on the first read. No provider: the admin reads as not
  // known, which is all a sweep needs.
  SessionContext: createContext<unknown>(undefined),
};

/** The role the swept pages' admin holds; every mock answer must be for it. */
export const SWEEP_SESSION_ROLE = session.data.user.role;

type InProcessMockApi = typeof import("@/lib/inProcessMockApi");
type MockApiInput = Parameters<InProcessMockApi["answerMockApiInProcess"]>[0];
type MockApiResult = Awaited<
  ReturnType<InProcessMockApi["answerMockApiInProcess"]>
>;

/** One answer the in-process mock API gave while a swept page drew. */
export type SweepMockAnswer = {
  /**
   * The method and path with no query, as `GET /admin/partner-lists`: the
   * width harness's form, so it compares with a route's `mockGaps`.
   */
  request: string;
  status: number;
  /** The role the mock answered as. */
  role: string | undefined;
  /** The answer's `message`, when it has one. */
  message: string | undefined;
};

/**
 * Every answer the in-process mock API gave since `renderBuiltPage` started
 * the current page, in order. The sweep fails a page on any refusal or error
 * that no known gap explains, so a page is judged on its loaded state, never
 * on "Could not load".
 */
export const sweepMockAnswers: SweepMockAnswer[] = [];

/**
 * A test may answer a request itself (a planted refusal). Returning
 * undefined answers through the mock as usual.
 */
export const sweepMockOverride: {
  answer: ((input: MockApiInput) => MockApiResult | undefined) | undefined;
} = { answer: undefined };

function messageOf(body: unknown): string | undefined {
  if (body && typeof body === "object" && "message" in body) {
    const { message } = body as { message: unknown };
    if (typeof message === "string") return message;
  }
  return undefined;
}

/**
 * The in-process mock API answering as the signed-in admin above, as
 * `/api/mock` does with that session's role, and recording each answer.
 *
 * It replaces the one door every in-browser path shares
 * (`answerMockApiInProcess`, statically imported by the fetch shim,
 * `ApiClient` and the axios adapter), never `mockApiCore` itself: those paths
 * load `mockApiCore` with `import()`, and Vitest hands concurrent `import()`
 * calls from one module the unmocked file, so reads fired together went out
 * with no role and the mock answered them as a viewer (#5728 review, M1).
 */
export async function inProcessMockApiAsSession(
  importOriginal: () => Promise<InProcessMockApi>,
): Promise<InProcessMockApi> {
  const actual = await importOriginal();
  return {
    ...actual,
    answerMockApiInProcess: async (input) => {
      const asAdmin = { ...input, role: input.role ?? SWEEP_SESSION_ROLE };
      const result =
        sweepMockOverride.answer?.(asAdmin) ??
        (await actual.answerMockApiInProcess(asAdmin));
      sweepMockAnswers.push({
        request: `${asAdmin.method.toUpperCase()} /${asAdmin.path.join("/")}`,
        status: result.status,
        role: asAdmin.role,
        message: messageOf(result.body),
      });
      return result;
    },
  };
}
