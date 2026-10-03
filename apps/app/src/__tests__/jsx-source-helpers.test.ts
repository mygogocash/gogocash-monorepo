import { describe, expect, it } from "vitest";

import { jsxElementWhere, styleProps } from "../test-support/jsxSource";

/*
 * The helpers the source-reading guards anchor on (#2666). Every guard that
 * used them before this file sliced with `indexOf("style={styles.x}")`, which
 * found nothing the day that element's style took another form — and an empty
 * slice passes a `not.toContain`. So the forms a refactor actually moves
 * between are the cases here: the same element written three ways has to come
 * back the same.
 */

const STYLE_FORMS = [
  "style={styles.card}",
  "style={[styles.card]}",
  "style={({ pressed }) => [styles.card, pressed && styles.controlPressed]}",
] as const;

const CHILDREN = `
  <View style={styles.inner}>
    <Text>{tc("Inside")}</Text>
  </View>
`;

describe("jsxElementWhere > finds an element by its opening tag", () => {
  it.each(STYLE_FORMS)("given %s > then the body is the same", (style) => {
    const source = `<Pressable\n  accessibilityRole="button"\n  ${style}\n>${CHILDREN}</Pressable>`;
    expect(
      jsxElementWhere(source, "Pressable", (head) =>
        head.includes("styles.card"),
      ),
    ).toBe(CHILDREN);
  });

  it("given an arrow-function prop before style > then it reads past its =>", () => {
    const source = [
      `<Pressable onPress={() => go("/a")} style={styles.other}><Text>a</Text></Pressable>`,
      `<Pressable onPress={() => go("/b")} style={styles.card}>${CHILDREN}</Pressable>`,
    ].join("\n");
    expect(
      jsxElementWhere(source, "Pressable", (head) =>
        head.includes("styles.card"),
      ),
    ).toBe(CHILDREN);
  });

  it("given a nested element of the same tag > then it closes on the outer one", () => {
    const source = `<Pressable style={styles.card}>
  <Pressable style={styles.inner}><Text>inner</Text></Pressable>
  <Pressable style={styles.icon} />
  <Text>after the inner one</Text>
</Pressable>
<Text>outside</Text>`;
    const body = jsxElementWhere(source, "Pressable", (head) =>
      head.includes("styles.card"),
    );
    expect(body).toContain("styles.inner");
    expect(body).toContain("after the inner one");
    expect(body).not.toContain("outside");
  });

  it("given comments with braces and a tag in prose > then neither counts", () => {
    const source = `<Pressable
  // opens the { menu
  style={styles.card}
>
  {/* not a real <Pressable> in here */}
  <Text>after the comment</Text>
</Pressable>
<Text>outside</Text>`;
    const body = jsxElementWhere(source, "Pressable", (head) =>
      head.includes("styles.card"),
    );
    expect(body).toContain("after the comment");
    expect(body).not.toContain("outside");
    expect(body).not.toMatch(/<Pressable\b/);
  });

  it("given no element matches > then it throws instead of returning nothing", () => {
    expect(() => jsxElementWhere(CHILDREN, "Pressable", () => true)).toThrow();
  });

  it("given two elements match > then it throws instead of picking one", () => {
    const source = `<View style={styles.card}><Text>a</Text></View>\n<View style={styles.card}><Text>b</Text></View>`;
    expect(() =>
      jsxElementWhere(source, "View", (head) => head.includes("styles.card")),
    ).toThrow();
  });
});

describe("styleProps > every style prop, in any form", () => {
  it("given all three forms > then all three come back, whole", () => {
    const source = STYLE_FORMS.map(
      (style) => `<Pressable ${style}><Text>x</Text></Pressable>`,
    ).join("\n");
    expect(styleProps(source)).toEqual(
      STYLE_FORMS.map((style) => style.slice("style={".length, -1)),
    );
  });

  it("given an object literal, a call and a template > then the prop is not cut short", () => {
    const style =
      "[styles.row, { borderColor: spendCategoryLine(hue, isDark), width: `${pct}%` }]";
    expect(styleProps(`<View style={${style}} />`)).toEqual([style]);
  });

  it("given comments with braces > then they are neither subjects nor in one", () => {
    const source = `{/* style={styles.fake} */}
<View
  style={[
    styles.row,
    // a } brace in prose
    isOn && styles.on /* and { another */,
  ]}
/>`;
    const props = styleProps(source);
    expect(props).toHaveLength(1);
    expect(props[0].replace(/\s+/g, " ")).toBe(
      "[ styles.row, isOn && styles.on , ]",
    );
  });

  it("given a prop named something else > then it is not a style prop", () => {
    expect(
      styleProps("<ScrollView contentContainerStyle={styles.content} />"),
    ).toEqual([]);
  });

  it("given a style prop that never closes > then it throws", () => {
    expect(() =>
      styleProps("<View style={[styles.row, { a: 1 ]} />"),
    ).toThrow();
  });
});
