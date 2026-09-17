import { describe, expect, it } from "vitest";
import { shouldLightDismissDialog } from "./dialogLightDismiss";

const dialogBox = {
  getBoundingClientRect: () => ({
    top: 100,
    left: 100,
    width: 200,
    height: 200,
  }),
};

describe("shouldLightDismissDialog", () => {
  it("given a click on a child of the dialog > then does not dismiss", () => {
    expect(
      shouldLightDismissDialog(
        dialogBox,
        { clientX: 50, clientY: 50 },
        false,
      ),
    ).toBe(false);
  });

  it("given a click on the dialog whose coordinates are inside the box > then does not dismiss", () => {
    expect(
      shouldLightDismissDialog(
        dialogBox,
        { clientX: 150, clientY: 150 },
        true,
      ),
    ).toBe(false);
  });

  it("given a click on the dialog whose coordinates are outside the box > then dismisses", () => {
    expect(
      shouldLightDismissDialog(
        dialogBox,
        { clientX: 10, clientY: 10 },
        true,
      ),
    ).toBe(true);
  });
});
