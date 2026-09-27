import type { ReactNode } from "react";
import type { Animated } from "react-native";

/*
 * What the v2 GoGoLink entry sheet receives from CustomerGoLinkScreen.
 *
 * Presentation only. Every field is a value, handler or node the screen
 * already owns: the clipboard read, validation, error choice, resolve, mint,
 * consent wall and auth redirect all stay in the screen, and this sheet only
 * reports taps back through the handlers it is given.
 */
export type GoLinkSheetV2ViewModel = {
  /** The last pasted link, shown read-only in the field ("" before a paste). */
  readonly pastedText: string;
  /**
   * The English copy key of the current error, passed to tc() by the view.
   * "" means no error. The screen decides which key applies.
   */
  readonly errorKey: string;
  /** The screen's Paste and Go handler (reads the clipboard, then resolves). */
  readonly onPasteAndGo: () => void | Promise<void>;
  /** Opens the screen's GoGoLink guide dialog (the screen plays the haptic). */
  readonly onOpenGuide: () => void;
  /** Runs the screen's exit animation, then dismisses the route. */
  readonly onClose: () => void;
  /** True while the exit animation runs: the sheet stops taking touches. */
  readonly isClosing: boolean;
  /** Scrim opacity, animated by the screen (0 -> 1 on enter). */
  readonly backdropOpacity: Animated.Value;
  /** Sheet rise, animated by the screen (32 -> 0 on enter, -> 40 on exit). */
  readonly sheetTranslateY: Animated.Value;
  /** The guide, result and consent-wall overlays, rendered over the sheet. */
  readonly overlays: ReactNode;
};
