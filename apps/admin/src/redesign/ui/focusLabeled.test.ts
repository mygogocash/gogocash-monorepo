// @vitest-environment happy-dom
/**
 * `focusLabeled` is what a page hands the error kit's `onFixField` when the
 * field it must focus is drawn by a part that gives out no ref (`FormField`,
 * the `ConfirmDialog` reason): the label is the handle.
 */
import { afterEach, describe, expect, it } from "vitest";

import { focusLabeled } from "./focusLabeled";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("focusLabeled", () => {
  it("given a label that points at a control with for > then that control takes focus", () => {
    document.body.innerHTML = `
      <label for="name">Plan name</label><input id="name" />
      <label for="price">Price</label><input id="price" />`;
    focusLabeled("Price");
    expect(document.activeElement?.id).toBe("price");
  });

  it("given a label that wraps its control > then the wrapped control takes focus", () => {
    document.body.innerHTML = `<label>Code <input id="code" /></label>`;
    focusLabeled("Code");
    expect(document.activeElement?.id).toBe("code");
  });

  it("given a label that goes on after the name, such as (required) > then it still matches", () => {
    document.body.innerHTML = `<label for="why">Reason (required)</label><textarea id="why"></textarea>`;
    focusLabeled("Reason");
    expect(document.activeElement?.id).toBe("why");
  });

  it("given the same label on the page and in an open dialog > then the dialog's control takes focus", () => {
    document.body.innerHTML = `
      <label for="page-reason">Reason</label><input id="page-reason" />
      <div role="dialog">
        <label for="dialog-reason">Reason</label><textarea id="dialog-reason"></textarea>
      </div>`;
    focusLabeled("Reason");
    expect(document.activeElement?.id).toBe("dialog-reason");
  });

  it("given an open dialog with no such label > then the page's control takes focus", () => {
    document.body.innerHTML = `
      <label for="score">New score</label><input id="score" />
      <div role="dialog"><label for="other">Other</label><input id="other" /></div>`;
    focusLabeled("New score");
    expect(document.activeElement?.id).toBe("score");
  });

  it("given a name no label starts with > then focus stays where it was", () => {
    document.body.innerHTML = `<input id="first" /><label for="x">Price</label><input id="x" />`;
    document.getElementById("first")?.focus();
    focusLabeled("Weight");
    expect(document.activeElement?.id).toBe("first");
  });

  it("given a label with no control > then nothing throws and focus stays", () => {
    document.body.innerHTML = `<input id="first" /><label for="gone">Price</label>`;
    document.getElementById("first")?.focus();
    expect(() => focusLabeled("Price")).not.toThrow();
    expect(document.activeElement?.id).toBe("first");
  });
});
