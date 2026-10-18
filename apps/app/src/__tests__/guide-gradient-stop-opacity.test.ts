import { describe, expect, it } from "vitest";

import { splitStopColor } from "@mobile/design/guide/guideStopColor";

/*
 * react-native-svg on iOS paints an rgba() gradient stop at full strength, so
 * the Quest round line's glint (see-through gold at both ends) drew as a solid
 * gold block. A stop's alpha now goes on stopOpacity, as the app's other
 * gradients already pass it.
 */
describe("guide gradient stops", () => {
  it("given a see-through rgba stop > the colour is plain rgb and its alpha is the stop's opacity", () => {
    expect(splitStopColor("rgba(255, 214, 102, 0)")).toEqual({ opacity: 0, stopColor: "rgb(255, 214, 102)" });
    expect(splitStopColor("rgba(255, 214, 102, 0.85)")).toEqual({ opacity: 0.85, stopColor: "rgb(255, 214, 102)" });
  });

  it("given a solid hex or rgb stop > it stays as it is, fully opaque", () => {
    expect(splitStopColor("#00CC99")).toEqual({ opacity: 1, stopColor: "#00CC99" });
    expect(splitStopColor("rgb(1, 2, 3)")).toEqual({ opacity: 1, stopColor: "rgb(1, 2, 3)" });
  });
});
