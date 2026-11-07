"use client";

import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import { useTheme } from "@/context/ThemeContext";
import { useEffect } from "react";

/**
 * PWA / mobile browser UI chrome; updates when user toggles light/dark. It
 * takes the colour of the page behind it.
 */
const THEME_COLOR_LIGHT = "#ffffff";
const THEME_COLOR_DARK = "#111827";

/**
 * Inside the redesigned frame the page is the ggc `page` token (#5705, S5). A
 * meta tag cannot read a CSS variable, so the token's two values are written
 * here, and `ThemeColorMeta.test.tsx` pins them to tokens.json.
 */
// design-ok: the ggc page token mirrored for the meta tag, pinned by test.
const GGC_PAGE = { light: "#f4f6f5", dark: "#121614" } as const;

export default function ThemeColorMeta() {
  const { theme } = useTheme();
  // The classic frame keeps its own white and gray-900 until the frame piece
  // is on (fail closed, like the frame itself in `(admin)/layout.tsx`).
  const framed = isAdminDesignMixOn("frame");

  useEffect(() => {
    const content = framed
      ? GGC_PAGE[theme]
      : theme === "dark"
        ? THEME_COLOR_DARK
        : THEME_COLOR_LIGHT;
    let el = document.querySelector('meta[name="theme-color"]');
    if (!el) {
      el = document.createElement("meta");
      el.setAttribute("name", "theme-color");
      document.head.appendChild(el);
    }
    el.setAttribute("content", content);
  }, [theme, framed]);

  return null;
}
