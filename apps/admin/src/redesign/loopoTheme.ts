import { isAdminDesignMixOn } from "@/config/adminDesignMix";

/**
 * The Loopo look (`loopo` design-mix piece, Fronk, 12 Dec 2026).
 *
 * Loopo is Ingot UI's free dashboard system (MIT; github.com/jubayer910/Loopo,
 * forked at github.com/mygogocash/Loopo). The admin takes its look, not its
 * code: warm neutral grounds, hairline cards with a soft card shadow, larger
 * corners and the Geist face. GoGoCash green stays the accent, so money,
 * status and focus colours read as they always have.
 *
 * It is a token swap, not a rewrite. While the piece is on, <html> carries
 * `data-ggc-theme="loopo"` and globals.css points the ggc neutrals, corners,
 * shadows and faces at the `--loopo-*` values (light under `:root`, dark under
 * `.dark`), so the frame and every page built on the kit change together and
 * no page's markup or logic changes. The frame's nav items add one class set
 * of their own (a white card for the open page, as Loopo's sidebar draws it).
 *
 * It needs "frame", like the classic skin. The mix fails closed, so
 * production keeps today's look until the owner adds the piece; preview runs
 * "all", which includes it.
 */
export function isLoopoThemeOn(): boolean {
  return isAdminDesignMixOn("frame") && isAdminDesignMixOn("loopo");
}

/**
 * The attribute that turns the look on for the whole document: spread it on
 * <html> (`<html {...loopoThemeAttrs()}>`), so dialogs and menus that portal
 * to <body> take it too. Empty when the look is off, so the markup is exactly
 * as it was.
 */
export function loopoThemeAttrs(): { "data-ggc-theme"?: "loopo" } {
  return isLoopoThemeOn() ? { "data-ggc-theme": "loopo" } : {};
}
