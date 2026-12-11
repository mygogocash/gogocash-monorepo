import { act } from "@testing-library/react";
import { RefreshControl } from "react-native";

/*
 * Test-only reader for pull to refresh. react-native-web draws a RefreshControl
 * as a plain View around its ScrollView and drops `onRefresh` / `refreshing` /
 * `tintColor` from the DOM, so the only place those live is the React tree.
 * This walks the fibers under a render container and returns every mounted
 * RefreshControl, with the DOM node it wraps (the page's ScrollView is its
 * first child). Never bundled into the app.
 */

type Fiber = {
  child: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  sibling: Fiber | null;
  stateNode: unknown;
  type: unknown;
};

export type MountedRefreshControl = {
  /** The View react-native-web draws for the control; the ScrollView it guards is inside it. */
  element: HTMLElement | null;
  /** False where the page has no pull (desktop widths); Android honours it, the web has no pull. */
  enabled: boolean | undefined;
  onRefresh: (() => unknown) | undefined;
  /** How far down the spinner sits (below the status bar on a phone). */
  progressViewOffset: number | undefined;
  refreshing: boolean | undefined;
  tintColor: string | undefined;
};

function rootFiber(container: HTMLElement): Fiber | null {
  const key = Object.keys(container).find((name) => name.startsWith("__reactContainer$"));
  const created = key ? ((container as unknown as Record<string, Fiber>)[key] ?? null) : null;
  // The container keeps the HostRoot it was created with; after a commit the live
  // tree hangs off the FiberRoot's `current`, which may be that fiber's alternate.
  const fiberRoot = created?.stateNode as { current?: Fiber } | undefined;
  return fiberRoot?.current ?? created;
}

function firstHostNode(fiber: Fiber | null): HTMLElement | null {
  let node = fiber?.child ?? null;
  while (node) {
    if (node.stateNode instanceof HTMLElement) return node.stateNode;
    const nested = firstHostNode(node);
    if (nested) return nested;
    node = node.sibling;
  }
  return null;
}

/** Every RefreshControl mounted under `container`, in tree order. */
export function findRefreshControls(container: HTMLElement): MountedRefreshControl[] {
  const found: MountedRefreshControl[] = [];
  const visit = (fiber: Fiber | null) => {
    let node = fiber;
    while (node) {
      if (node.type === RefreshControl) {
        const props = node.memoizedProps ?? {};
        found.push({
          element: firstHostNode(node),
          enabled: props.enabled as boolean | undefined,
          onRefresh: props.onRefresh as (() => unknown) | undefined,
          progressViewOffset: props.progressViewOffset as number | undefined,
          refreshing: props.refreshing as boolean | undefined,
          tintColor: props.tintColor as string | undefined,
        });
      }
      visit(node.child);
      node = node.sibling;
    }
  };
  visit(rootFiber(container)?.child ?? null);
  return found;
}

/** The page's one RefreshControl; throws when there is none or more than one stacked. */
export function getOnlyRefreshControl(container: HTMLElement): MountedRefreshControl {
  const controls = findRefreshControls(container);
  if (controls.length !== 1) {
    throw new Error(`expected exactly one RefreshControl, found ${controls.length}`);
  }
  return controls[0];
}

/** Pull the page's one RefreshControl, as a member's swipe would, and let the refresh run. */
export async function pullToRefresh(container: HTMLElement): Promise<void> {
  const control = getOnlyRefreshControl(container);
  if (!control.onRefresh) throw new Error("the RefreshControl has no onRefresh");
  await act(async () => {
    await control.onRefresh?.();
  });
}
