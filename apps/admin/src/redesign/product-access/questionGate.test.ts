// @vitest-environment happy-dom
/**
 * The page's question gate: only the part that holds the page frees it
 * (review r5 L1). The page test pinned this with two products, one counting
 * while the other saved; with GoGoCompare the one product left (#6834 step 3)
 * that test went, so the owner check in `release` is pinned here (#6938
 * review F2).
 */
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useQuestionGate } from "./questionGate";

describe("useQuestionGate", () => {
  it("a release by a part that does not hold the page > the holder's question still holds it", () => {
    const { result } = renderHook(() => useQuestionGate());
    const gate = result.current;

    expect(gate.claim("seat-a", "GoGoCompare")).toBe(true);
    gate.release("seat-b");
    expect(gate.heldFor("seat-b")).toBe("GoGoCompare");

    // The holder's own release frees it, so the gate is not simply stuck.
    gate.release("seat-a");
    expect(gate.heldFor("seat-b")).toBeNull();
  });
});
