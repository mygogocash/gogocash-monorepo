import { describe, expect, it } from "vitest";
import {
  StackRouter,
  type StackNavigationState,
} from "expo-router/build/react-navigation/routers/StackRouter";
import {
  resolveCustomerV2LinkAction,
  resolveCustomerV2NavigationAction,
} from "@mobile/navigation/customerV2Navigation";

type RouteParams = Record<string, object | undefined>;
type StackState = StackNavigationState<RouteParams>;

const ACTION_TYPES = {
  navigate: "NAVIGATE",
  dismissTo: "POP_TO",
  replace: "REPLACE",
  push: "PUSH",
} as const;

/** Root-stack route names for the paths these tests visit. */
const ROUTE_NAMES = [
  "(tabs)",
  "coupons",
  "wallet",
  "login",
  "services",
  "shop/[id]",
  "withdraw/index",
  "wallet/coupons",
  "missing-orders",
];

function routeNameForPath(path: string): string {
  const pathname = path.split("?")[0];
  if (["/", "/discover", "/shops", "/quest", "/profile"].includes(pathname)) {
    return "(tabs)";
  }
  if (pathname.startsWith("/shop/")) return "shop/[id]";
  if (pathname === "/withdraw") return "withdraw/index";
  return pathname.slice(1);
}

function createRootStack(): { router: ReturnType<typeof StackRouter>; state: StackState } {
  return {
    router: StackRouter({ initialRouteName: "(tabs)" }),
    state: {
      stale: false,
      type: "stack",
      key: "root",
      index: 0,
      routeKeySeq: 1,
      routeNames: ROUTE_NAMES,
      routes: [{ key: "original-home", name: "(tabs)" }],
    },
  };
}

function reduce(
  router: ReturnType<typeof StackRouter>,
  state: StackState,
  type: (typeof ACTION_TYPES)[keyof typeof ACTION_TYPES],
  path: string,
): StackState {
  const result = router.getStateForAction(
    state,
    { type, payload: { name: routeNameForPath(path) } },
    { routeNames: ROUTE_NAMES, routeGetIdList: {} },
  );
  expect(result).not.toBeNull();
  return result!.state;
}

describe("v2 primary navigation history", () => {
  it.each([
    ["/", "/coupons", "navigate"],
    ["/", "/profile", "navigate"],
    ["/shops", "/", "navigate"],
    ["/coupons", "/", "dismissTo"],
    ["/wallet", "/profile", "dismissTo"],
    ["/shop/brand", "/", "dismissTo"],
    // Menu → menu: POP_TO returns to a copy already behind, and otherwise
    // takes the current screen's place exactly like REPLACE did.
    ["/wallet", "/coupons", "dismissTo"],
    ["/login", "/coupons", "dismissTo"],
    // Menu destinations from their own child routes return to the menu root
    // instead of appending another copy of it.
    ["/shop/brand", "/coupons", "dismissTo"],
    ["/withdraw", "/wallet", "dismissTo"],
    ["/wallet/coupons", "/wallet", "dismissTo"],
    ["/missing-orders", "/coupons", "dismissTo"],
    ["/shop/brand", "/login?callbackUrl=%2Fwallet", "push"],
    ["/coupons", "/login?callbackUrl=%2Fwallet", "replace"],
    ["/", "/login?callbackUrl=%2Fprofile", "push"],
  ])("%s → %s uses %s", (from, to, expected) => {
    expect(resolveCustomerV2NavigationAction(from, to)).toBe(expected);
  });

  it("keeps one Home navigator and at most one menu screen through repeated native stack switches", () => {
    // Exercise the installed router: NAVIGATE appends a stack entry when the
    // target is behind the current screen. Mock-only route assertions missed it.
    const router = StackRouter({ initialRouteName: "(tabs)" });
    const routeNames = ["(tabs)", "coupons", "wallet", "login"];
    let state: StackNavigationState<Record<string, object | undefined>> = {
      stale: false,
      type: "stack",
      key: "root",
      index: 0,
      routeKeySeq: 1,
      routeNames,
      routes: [{ key: "original-home", name: "(tabs)" }],
    };
    const types = {
      navigate: "NAVIGATE",
      dismissTo: "POP_TO",
      replace: "REPLACE",
      push: "PUSH",
    } as const;
    let current = "/";
    for (let cycle = 0; cycle < 20; cycle += 1) {
      for (const destination of [
        "/coupons",
        "/wallet",
        "/login?callbackUrl=%2Fprofile",
        "/",
      ]) {
        const action = resolveCustomerV2NavigationAction(current, destination);
        const name =
          destination === "/" ? "(tabs)" : destination.slice(1).split("?")[0];
        const result = router.getStateForAction(
          state,
          {
            type: types[action],
            payload: { name },
          },
          { routeNames, routeGetIdList: {} },
        );
        expect(result).not.toBeNull();
        state = result!.state;
        expect(state.routes.length).toBeLessThanOrEqual(2);
        expect(state.routes[0].key).toBe("original-home");
        current = destination.split("?")[0];
      }
      expect(state.routes).toHaveLength(1);
    }
  });

  it("returns to the existing menu screen when the dock is tapped from one of its child routes", () => {
    // Deals → brand page → Deals (and Activity → Withdraw → Activity) used to
    // NAVIGATE, which appends another menu copy on every loop.
    let { router, state } = createRootStack();
    let current = "/";
    const dock = (destination: string) => {
      const action = resolveCustomerV2NavigationAction(current, destination);
      state = reduce(router, state, ACTION_TYPES[action], destination);
      current = destination.split("?")[0];
    };
    const open = (path: string) => {
      state = reduce(router, state, "PUSH", path);
      current = path;
    };
    const names = () => state.routes.map((route) => route.name);

    for (let cycle = 0; cycle < 20; cycle += 1) {
      dock("/coupons");
      open("/shop/brand");
      dock("/coupons");
      expect(names()).toEqual(["(tabs)", "coupons"]);
      open("/shop/brand");
      dock("/wallet");
      open("/withdraw");
      dock("/wallet");
      open("/withdraw");
      dock("/coupons");
      dock("/wallet");
      open("/wallet/coupons");
      dock("/coupons");
      dock("/wallet");
      open("/missing-orders");
      dock("/login?callbackUrl=%2Fprofile");
      dock("/coupons");
      dock("/wallet");
      expect(names()).toEqual(["(tabs)", "wallet"]);

      // No dock move ever leaves two copies of one screen behind.
      expect(new Set(names()).size).toBe(names().length);
      expect(state.routes.length).toBeLessThanOrEqual(3);
      expect(state.routes[0].key).toBe("original-home");

      dock("/");
      expect(state.routes).toHaveLength(1);
      expect(state.routes[0].key).toBe("original-home");
    }
  });
});

describe("v2 links into the tab navigator", () => {
  it.each([
    ["/services", "/shops", "dismissTo"],
    ["/services", "/quest", "dismissTo"],
    ["/coupons", "/shops", "dismissTo"],
    ["/wallet", "/shops", "dismissTo"],
    // Root-stack destinations still push on top of the page that opened them.
    ["/services", "/coupons", "push"],
    ["/services", "/category/Travel", "push"],
    ["/services", "/login?callbackUrl=%2Ffavorite", "push"],
    // Inside (tabs) a push already lands in the existing tab navigator.
    ["/", "/shops", "push"],
    ["/profile", "/quest", "push"],
  ])("%s → %s uses %s", (from, to, expected) => {
    expect(resolveCustomerV2LinkAction(from, to)).toBe(expected);
  });

  it("returns to the original tabs from a root-stack page instead of stacking a second (tabs)", () => {
    let { router, state } = createRootStack();
    state = reduce(router, state, "PUSH", "/services");
    const action = resolveCustomerV2LinkAction("/services", "/shops");
    state = reduce(router, state, ACTION_TYPES[action], "/shops");
    expect(state.routes.map((route) => route.key)).toEqual(["original-home"]);
  });
});
