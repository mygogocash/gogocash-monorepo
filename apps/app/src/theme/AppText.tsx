import { forwardRef, isValidElement, type ComponentRef, type ReactNode } from "react";
import {
  StyleSheet,
  Text as RNText,
  TextInput as RNTextInput,
  type TextInputProps,
  type TextProps,
} from "react-native";

import {
  applyDesignMixTextRules,
  designMixTextKind,
  isDesignMixTextRulesOn,
  type DesignMixTextKind,
  type DesignMixTextRole,
} from "@mobile/design/designMixType";
import { applyIosFontToStyle } from "@mobile/theme/iosFontFace";

/** The plain words inside a text, nested texts included, so the mix can tell numbers from words. */
function plainText(children: ReactNode): string {
  if (typeof children === "string" || typeof children === "number") return String(children);
  if (Array.isArray(children)) return children.map(plainText).join("");
  if (isValidElement<{ children?: ReactNode }>(children)) return plainText(children.props.children);
  return "";
}

const NUMBER_KEYBOARDS: ReadonlySet<string> = new Set(["numeric", "number-pad", "decimal-pad", "phone-pad"]);

function remapStyle(
  style: TextProps["style"],
  role: DesignMixTextRole = "text",
  kind: () => DesignMixTextKind = () => "words",
  numberOfLines?: number,
): TextProps["style"] {
  if (style == null) return style;
  const flat = StyleSheet.flatten(style);
  if (!flat || typeof flat !== "object") return style;
  // Local design mix: one text ladder and iPhone weights on every text in the
  // app (owner, 2026-10-07). Release builds never turn it on.
  const ruled = isDesignMixTextRulesOn()
    ? applyDesignMixTextRules(flat as Record<string, unknown>, role, kind(), numberOfLines)
    : (flat as Record<string, unknown>);
  return applyIosFontToStyle(ruled) as typeof flat;
}

export type AppTextProps = TextProps & {
  /** Local design mix: tab-bar words are the only text under 12, the Home greeting the only words over 16. */
  readonly textRole?: DesignMixTextRole;
};

export const Text = forwardRef<ComponentRef<typeof RNText>, AppTextProps>(
  function Text({ style, textRole, ...rest }, ref) {
    const kind = () => designMixTextKind(plainText(rest.children));
    return <RNText ref={ref} {...rest} style={remapStyle(style, textRole, kind, rest.numberOfLines)} />;
  },
);
Text.displayName = "Text";

export const TextInput = forwardRef<
  ComponentRef<typeof RNTextInput>,
  TextInputProps
>(function TextInput({ style, ...rest }, ref) {
  const kind = (): DesignMixTextKind =>
    rest.keyboardType && NUMBER_KEYBOARDS.has(rest.keyboardType) ? "number" : "words";
  return <RNTextInput ref={ref} {...rest} style={remapStyle(style, "input", kind)} />;
});
TextInput.displayName = "TextInput";
