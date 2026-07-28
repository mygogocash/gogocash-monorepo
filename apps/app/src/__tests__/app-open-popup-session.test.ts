import { beforeEach, describe, expect, it } from "vitest";

import {
  consumeAppOpenPopupSlot,
  resetAppOpenPopupSessionForTests,
} from "@mobile/features/appOpenPopup/appOpenPopupSession";

describe("appOpenPopupSession", () => {
  beforeEach(() => {
    resetAppOpenPopupSessionForTests();
  });

  it("given a fresh session > then the first caller claims the slot", () => {
    expect(consumeAppOpenPopupSlot()).toBe(true);
  });

  it("given the slot was already claimed > then every later caller is refused", () => {
    consumeAppOpenPopupSlot();

    expect(consumeAppOpenPopupSlot()).toBe(false);
    expect(consumeAppOpenPopupSlot()).toBe(false);
  });
});
