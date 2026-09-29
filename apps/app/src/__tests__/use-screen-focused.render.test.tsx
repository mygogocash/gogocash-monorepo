import { createElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { NavigationContext } from "expo-router/react-navigation";
import { describe, expect, it } from "vitest";

import { useScreenFocused } from "@mobile/navigation/useScreenFocused";

/*
 * Login and Home mount <StatusBar style="light" /> only while focused:
 * expo-status-bar keeps a stack, so an entry left under a pushed screen
 * (Terms / Privacy over login) would keep its icons white on a white page.
 */
function Probe() {
  return createElement("span", { "data-testid": "focus" }, String(useScreenFocused()));
}

function fakeNavigation(initiallyFocused: boolean) {
  const listeners: Record<string, Array<() => void>> = { focus: [], blur: [] };
  return {
    isFocused: () => initiallyFocused,
    addListener: (event: "focus" | "blur", fn: () => void) => {
      listeners[event]!.push(fn);
      return () => {
        listeners[event] = listeners[event]!.filter((entry) => entry !== fn);
      };
    },
    emit: (event: "focus" | "blur") => listeners[event]!.forEach((fn) => fn()),
  };
}

describe("useScreenFocused", () => {
  it("is true outside a navigator, so tests and non-navigator hosts do not throw", () => {
    render(createElement(Probe));
    expect(screen.getByTestId("focus").textContent).toBe("true");
  });

  it("follows the route's blur and focus events", () => {
    const navigation = fakeNavigation(true);
    render(
      createElement(
        NavigationContext.Provider,
        { value: navigation as never },
        createElement(Probe),
      ),
    );
    expect(screen.getByTestId("focus").textContent).toBe("true");
    act(() => navigation.emit("blur"));
    expect(screen.getByTestId("focus").textContent).toBe("false");
    act(() => navigation.emit("focus"));
    expect(screen.getByTestId("focus").textContent).toBe("true");
  });

  it("re-syncs when focus changes between the first render and the effect", () => {
    // The initial state reads true, then the route blurs before the listeners
    // attach: the effect must pick up the new value rather than miss the event.
    const reads = [true, false];
    const navigation = { ...fakeNavigation(true), isFocused: () => reads.shift() ?? false };
    render(
      createElement(
        NavigationContext.Provider,
        { value: navigation as never },
        createElement(Probe),
      ),
    );
    expect(screen.getByTestId("focus").textContent).toBe("false");
  });
});
