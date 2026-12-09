import { existsSync } from "node:fs";
import { join } from "node:path";

import { act, render } from "@testing-library/react";
import { Suspense, type ComponentType, type ReactNode } from "react";
import { vi } from "vitest";

import { getQueryClient } from "@/lib/query/queryClient";

import { HARNESS_DESIGN_MIX } from "../../../e2e/width-harness/routes";

import { routeParams, type BuiltPage } from "./builtPages";
import { sweepAddress, sweepMockAnswers } from "./sweepMocks";

/**
 * Renders one built redesign page the way the admin serves it in mock mode
 * (#5708, S19): every piece on (`HARNESS_DESIGN_MIX`: `all` plus the pieces
 * a route turns on only by name), no API
 * URL, the route file's own layouts around the page (the redesign frame for
 * `(admin)` pages), and the root layout's body: the mock-data banner and the
 * app's providers.
 *
 * Data comes from the admin's own mock API in-process, through the
 * static-export path the Firebase review build uses (`isStaticHostingClient`):
 * the axios client, `ApiClient` and `fetch` all answer through
 * `answerMockApiInProcess`, as the signed-in Super Admin, so a swept page
 * draws the same rows `npm run dev` shows with no API URL. Each answer lands
 * in `sweepMockAnswers` for the sweep to check that the page loaded. Nothing
 * here leaves the process.
 */

const APP_DIR = join(__dirname, "../../app");

type RouteProps = {
  params: Promise<Record<string, string>>;
  searchParams: Promise<Record<string, string>>;
};

/** Layout files between the root layout and `file`, outermost first. */
function layoutsFor(file: string): string[] {
  const dirs = file.split("/").slice(0, -1);
  const layouts: string[] = [];
  for (let depth = 1; depth <= dirs.length; depth += 1) {
    const layout = `${dirs.slice(0, depth).join("/")}/layout.tsx`;
    if (existsSync(join(APP_DIR, layout))) layouts.push(layout);
  }
  return layouts;
}

async function importRoute<T>(file: string): Promise<T> {
  const mod = (await import(/* @vite-ignore */ `@/app/${file}`)) as {
    default: T;
  };
  return mod.default;
}

let staticMockReady = false;

/**
 * Mock mode, as the static review build runs it: the static-export marker,
 * no API URL, every design piece on. Once per test file.
 */
async function installStaticMockApi(): Promise<void> {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", HARNESS_DESIGN_MIX);
  vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  if (staticMockReady) return;
  staticMockReady = true;
  const marker = document.createElement("meta");
  marker.name = "gogocash-static-export";
  marker.content = "1";
  document.head.append(marker);
  const { installFirebaseStaticShims } =
    await import("@/lib/installFirebaseStaticShims");
  installFirebaseStaticShims();
  // A failed read shows its error at once instead of after the app's backoff;
  // what the page draws for it is unchanged.
  const client = getQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
}

/**
 * Waits until the page has finished drawing: no read or write in flight and
 * the DOM unchanged for three ticks in a row (lazy parts and late answers
 * included). A page that never goes quiet (a live clock) is checked as it
 * stands after about three seconds. `ready` must also hold: a page loaded
 * through `next/dynamic` draws nothing and reads nothing while its chunk
 * loads, which looks quiet, so the sweep also waits for the page's own h1
 * (#7483).
 */
async function settle(ready: () => boolean = () => true): Promise<void> {
  const client = getQueryClient();
  let last = "";
  let quietTicks = 0;
  for (let tick = 0; tick < 300 && quietTicks < 3; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const html = document.body.innerHTML;
    const idle =
      client.isFetching() === 0 && client.isMutating() === 0 && ready();
    quietTicks = idle && html === last ? quietTicks + 1 : 0;
    last = html;
  }
}

/**
 * Renders `page` into `document.body` and waits for it to settle. The mock
 * API's answers while it drew are in `sweepMockAnswers` afterwards.
 */
export async function renderBuiltPage(page: BuiltPage): Promise<void> {
  await installStaticMockApi();
  getQueryClient().clear();
  sweepMockAnswers.length = 0;

  const [pathname, search = ""] = page.address.split("?");
  const params = routeParams(page.file, page.address);
  sweepAddress.pathname = pathname;
  sweepAddress.search = search;
  sweepAddress.params = params;
  window.history.replaceState(null, "", page.address);

  const props: RouteProps = {
    params: Promise.resolve(params),
    searchParams: Promise.resolve(
      Object.fromEntries(new URLSearchParams(search)),
    ),
  };
  // Route pages are server components with no hooks: call them, as Next does.
  const Page = await importRoute<(props: RouteProps) => ReactNode>(page.file);
  let tree: ReactNode = await Page(props);
  for (const layout of layoutsFor(page.file).reverse()) {
    const Layout =
      await importRoute<
        ComponentType<{ children: ReactNode; params: RouteProps["params"] }>
      >(layout);
    tree = <Layout params={props.params}>{tree}</Layout>;
  }

  const [{ default: InternalMockBanner }, { default: ClientProviders }] =
    await Promise.all([
      import("@/components/InternalMockBanner"),
      import("@/components/providers/ClientProviders"),
    ]);
  // The root layout's <body>; its <html> and fonts cannot render in a test DOM.
  // Rendered inside an awaited act(): the (admin) layout reads `params` with
  // use(), and a bare render() leaves that retry outside act, so the page
  // would never leave the Suspense fallback.
  await act(async () => {
    render(
      <>
        <InternalMockBanner />
        <ClientProviders>
          <Suspense fallback={null}>{tree}</Suspense>
        </ClientProviders>
      </>,
    );
  });
  const heading = page.heading;
  await settle(
    () =>
      heading === null ||
      Array.from(document.querySelectorAll("h1")).some((h1) =>
        (h1.textContent ?? "").includes(heading),
      ),
  );
}
