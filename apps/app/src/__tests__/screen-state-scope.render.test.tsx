import { createElement, Fragment, useEffect } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Text, View } from "react-native";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createScreenStateStores,
  ScreenStateScope,
  useScreenRef,
  useScreenState,
} from "@mobile/navigation/ScreenStateScope";

/*
 * Foldable plan, slice 1.4 (knowledge/surfaces/foldable-dual-pane.md).
 *
 * A screen that draws one tree below the desktop line and another above it
 * remounts the subtree when the window crosses the line. These tests swap the
 * parent element type, which is what such a screen does, and check that the
 * values held by the scope come back after the remount.
 */
const seen = {
  mounts: 0,
  setDraft: [] as Dispatch<SetStateAction<string>>[],
  refs: [] as MutableRefObject<string | null>[],
};

function Draft({ testID = "draft" }: { testID?: string }) {
  const [draft, setDraft] = useScreenState("draft", "");
  const inFlight = useScreenRef<string | null>("draft.inFlight", null);
  seen.setDraft.push(setDraft);
  seen.refs.push(inFlight);
  useEffect(() => {
    seen.mounts += 1;
  }, []);
  return createElement(Text, { testID }, draft === "" ? "(empty)" : draft);
}

/** Below the line the form sits at the root; above it, inside a page frame. */
function Screen({ wide, scoped = true }: { wide: boolean; scoped?: boolean }) {
  const body = wide
    ? createElement(View, { testID: "frame" }, createElement(Draft))
    : createElement(Fragment, null, createElement(Draft));
  return scoped ? createElement(ScreenStateScope, null, body) : body;
}

const shown = (testID = "draft") => screen.getByTestId(testID).textContent;
const lastSetter = () => seen.setDraft[seen.setDraft.length - 1]!;

describe("ScreenStateScope", () => {
  beforeEach(() => {
    seen.mounts = 0;
    seen.setDraft = [];
    seen.refs = [];
  });

  it("given text typed below the line > when the window crosses it > then the remounted form shows the same text", () => {
    const view = render(createElement(Screen, { wide: false }));
    act(() => lastSetter()("ORDER-1"));
    expect(shown()).toBe("ORDER-1");

    view.rerender(createElement(Screen, { wide: true }));
    // The swap really remounted the form; the value came from the scope.
    expect(seen.mounts).toBe(2);
    expect(shown()).toBe("ORDER-1");

    view.rerender(createElement(Screen, { wide: false }));
    expect(seen.mounts).toBe(3);
    expect(shown()).toBe("ORDER-1");
  });

  it("given a request that finishes after its form was swapped away > then its update reaches the form that replaced it", () => {
    const view = render(createElement(Screen, { wide: false }));
    const fromOldForm = lastSetter();

    view.rerender(createElement(Screen, { wide: true }));
    expect(seen.mounts).toBe(2);
    act(() => fromOldForm("sent"));

    expect(shown()).toBe("sent");
  });

  it("given an in-flight ref > when the window crosses the line > then both forms hold the same ref object", () => {
    const view = render(createElement(Screen, { wide: false }));
    const first = seen.refs[seen.refs.length - 1]!;
    first.current = "abort-upload";

    view.rerender(createElement(Screen, { wide: true }));
    const second = seen.refs[seen.refs.length - 1]!;

    expect(seen.mounts).toBe(2);
    expect(second).toBe(first);
    expect(second.current).toBe("abort-upload");
  });

  it("given two updates from one handler > then each reads the value the one before it stored", () => {
    render(createElement(Screen, { wide: false }));
    act(() => {
      lastSetter()((value) => `${value}a`);
      lastSetter()((value) => `${value}b`);
    });

    expect(shown()).toBe("ab");
  });

  it("given no scope > when the window crosses the line > then the form starts empty, as with useState", () => {
    const view = render(createElement(Screen, { scoped: false, wide: false }));
    act(() => lastSetter()("ORDER-1"));

    view.rerender(createElement(Screen, { scoped: false, wide: true }));

    expect(seen.mounts).toBe(2);
    expect(shown()).toBe("(empty)");
  });

  it("given two screens with the same key, each in its own scope > then a value set in one stays out of the other", () => {
    render(
      createElement(
        Fragment,
        null,
        createElement(ScreenStateScope, null, createElement(Draft, { testID: "a" })),
        createElement(ScreenStateScope, null, createElement(Draft, { testID: "b" })),
      ),
    );
    act(() => seen.setDraft[0]!("only in a"));

    expect(shown("a")).toBe("only in a");
    expect(shown("b")).toBe("(empty)");
  });

  it("given a store per account > when another account signs in and the first comes back > then the first finds its own values and ref, and the other starts empty", () => {
    const storeFor = createScreenStateStores();
    const AccountScreen = ({ account }: { account: string }) => (
      <ScreenStateScope key={account} store={storeFor(account)}>
        <Draft />
      </ScreenStateScope>
    );
    const view = render(createElement(AccountScreen, { account: "account-a" }));
    act(() => lastSetter()("ORDER-A"));
    const firstRef = seen.refs[seen.refs.length - 1];

    view.rerender(createElement(AccountScreen, { account: "account-b" }));
    expect(shown()).toBe("(empty)");
    expect(seen.refs[seen.refs.length - 1]).not.toBe(firstRef);

    view.rerender(createElement(AccountScreen, { account: "account-a" }));
    expect(shown()).toBe("ORDER-A");
    expect(seen.refs[seen.refs.length - 1]).toBe(firstRef);
  });
});
