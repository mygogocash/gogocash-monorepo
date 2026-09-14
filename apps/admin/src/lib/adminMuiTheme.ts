import { createTheme, type Theme } from "@mui/material/styles";

/**
 * The admin's MUI theme.
 *
 * WHY THIS EXISTS. Nine screens reach for `@mui/material/Autocomplete` because
 * a typeahead over ~195 markets or a few thousand offers is not a job for a
 * `<select>`. Until this file, those nine screens were handed
 * `createTheme({ palette: { mode } })` and nothing else — so every one of them
 * rendered stock MUI (4px corners, Roboto metrics, `#1976d2` focus, MUI's own
 * grey paper) inside a Tailwind admin whose controls are 44px tall, 8px
 * rounded, gray-300 bordered and brand-500 focused. The market switcher on
 * `/banner/modal-popups` is the case that was reported, but it was never one
 * screen's bug.
 *
 * Values come from `var(--color-*)`, which Tailwind v4 emits to `:root` from
 * the `@theme` block in `app/globals.css`. Referencing the variables rather
 * than copying hexes is what keeps this file from drifting the moment the ramp
 * is retuned, and it works inside a portalled popper because the variables are
 * on `:root`, not on a component.
 *
 * The geometry mirrors `scripts/control-system.mjs` — the ladder the
 * `lint:control-system` gate enforces on Tailwind class strings and cannot see
 * inside an emotion style object:
 *
 *   CONTROL_HEIGHT.L   h-11 lg:h-9   44px, 36px from the `lg` breakpoint
 *   CONTROL_PADDING.L  px-4          16px of text inset
 *   CONTROL_TEXT.L     text-sm       14px
 *
 * The popper surface deliberately copies the flatpickr calendar rule in
 * `globals.css` (`!rounded-xl !border !border-gray-200 !bg-white`,
 * `dark:!bg-gray-dark dark:!border-gray-800 dark:!shadow-theme-xl`) rather than
 * inventing a second floating-panel look, so the dropdown and the date picker
 * on the same form read as one family.
 *
 * Focus follows the FIELD treatment shared by `components/form/Select.tsx` and
 * `components/form/date-picker.tsx` — a brand-300 border plus a 3px brand-500
 * wash — not the 2px `focus-visible` ring `CONTROL_BASE` gives buttons. An
 * Autocomplete sits in a row of those fields, and matching the controls it is
 * beside matters more here than matching the buttons it is not.
 */

type Mode = "light" | "dark";

/** Breakpoint at which both control sizes step down. `lg` — see CONTROL_HEIGHT. */
const DESKTOP = "@media (min-width: 1024px)";

const CONTROL_HEIGHT_PX = 44;
const CONTROL_HEIGHT_DESKTOP_PX = 36;

/**
 * `--color-gray-dark` (#1a2231), not `--color-gray-900`, for floating panels in
 * dark mode: gray-900 is the page itself, so a popper painted with it has no
 * edge against the page behind it. This is the same value the flatpickr
 * calendar uses.
 */
function surfaces(mode: Mode) {
  const dark = mode === "dark";
  return {
    fieldBg: dark ? "var(--color-gray-900)" : "var(--color-white)",
    fieldText: dark ? "rgba(255,255,255,0.9)" : "var(--color-gray-800)",
    fieldBorder: dark ? "var(--color-gray-600)" : "var(--color-gray-300)",
    focusBorder: dark ? "var(--color-brand-800)" : "var(--color-brand-300)",
    placeholder: dark ? "rgba(255,255,255,0.3)" : "var(--color-gray-400)",
    icon: dark ? "var(--color-gray-400)" : "var(--color-gray-500)",
    paperBg: dark ? "var(--color-gray-dark)" : "var(--color-white)",
    paperBorder: dark ? "var(--color-gray-800)" : "var(--color-gray-200)",
    paperShadow: dark ? "var(--shadow-theme-xl)" : "var(--shadow-theme-lg)",
    optionHover: dark ? "rgba(255,255,255,0.05)" : "var(--color-gray-50)",
    optionSelectedBg: dark ? "rgba(70,95,255,0.15)" : "var(--color-brand-50)",
    optionSelectedText: dark
      ? "var(--color-brand-300)"
      : "var(--color-brand-700)",
    muted: dark ? "var(--color-gray-400)" : "var(--color-gray-500)",
  };
}

export function createAdminMuiTheme(mode: Mode): Theme {
  const s = surfaces(mode);

  return createTheme({
    palette: {
      mode,
      primary: { main: "#465fff" },
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: "var(--font-outfit), Outfit, sans-serif",
      fontSize: 14,
    },
    components: {
      MuiOutlinedInput: {
        styleOverrides: {
          root: {
            borderRadius: 8,
            backgroundColor: s.fieldBg,
            color: s.fieldText,
            fontSize: 14,
            lineHeight: "20px",
            boxShadow: "var(--shadow-theme-xs)",
            transition: "border-color 150ms, box-shadow 150ms",
            "& .MuiOutlinedInput-notchedOutline": {
              borderColor: s.fieldBorder,
              borderWidth: 1,
            },
            "&:hover .MuiOutlinedInput-notchedOutline": {
              borderColor: s.fieldBorder,
            },
            // `.Mui-focused` beats the hover rule above only at equal
            // specificity, so it is written with the same two-class depth.
            "&.Mui-focused .MuiOutlinedInput-notchedOutline": {
              borderColor: s.focusBorder,
              borderWidth: 1,
            },
            "&.Mui-focused": {
              boxShadow: "0 0 0 3px rgba(70, 95, 255, 0.2)",
            },
            "&.Mui-disabled": {
              opacity: 0.6,
              "& .MuiOutlinedInput-notchedOutline": {
                borderColor: s.fieldBorder,
              },
            },
          },
          input: {
            color: s.fieldText,
            "&::placeholder": { color: s.placeholder, opacity: 1 },
          },
        },
      },

      MuiAutocomplete: {
        styleOverrides: {
          /**
           * Height is pinned on the input ROOT rather than the input: MUI sizes
           * an Autocomplete from its chip/tag wrapper, so a height set on the
           * inner `<input>` leaves the bordered box its own default size and the
           * control ends up 40px next to a row of 44px fields.
           */
          inputRoot: {
            minHeight: CONTROL_HEIGHT_PX,
            padding: "0 8px 0 12px",
            [DESKTOP]: { minHeight: CONTROL_HEIGHT_DESKTOP_PX },
          },
          input: {
            padding: "0 4px !important",
            fontSize: 14,
          },
          paper: {
            marginTop: 8,
            borderRadius: 12,
            border: `1px solid ${s.paperBorder}`,
            backgroundColor: s.paperBg,
            backgroundImage: "none",
            boxShadow: s.paperShadow,
            color: s.fieldText,
          },
          /**
           * The option styles are nested here rather than written into the
           * `option` slot, even though that slot exists. MUI's own default
           * option rule is listbox-scoped, so a bare `.MuiAutocomplete-option`
           * from the slot loses the specificity contest for `padding` and
           * `min-height` — the rows render at MUI's 33px with `min-height: 0`
           * while `font-size` and `border-radius` appear to work, which makes
           * the failure look like a layout quirk rather than a dead override.
           * Nesting matches `.MuiAutocomplete-listbox .MuiAutocomplete-option`
           * and wins cleanly. Verified in the browser, not just in the theme
           * object: `adminMuiTheme.test.ts` pins this exact nested key for that
           * reason.
           */
          listbox: {
            padding: 4,
            "& .MuiAutocomplete-option": {
              borderRadius: 8,
              minHeight: CONTROL_HEIGHT_PX,
              padding: "8px 12px",
              fontSize: 14,
              color: s.fieldText,
              [DESKTOP]: { minHeight: CONTROL_HEIGHT_DESKTOP_PX },
              '&[aria-selected="true"]': {
                backgroundColor: s.optionSelectedBg,
                color: s.optionSelectedText,
                fontWeight: 500,
              },
              // Keyboard highlight and pointer hover are one look on purpose:
              // an operator arrowing down and an operator with a mouse should
              // not be told two different things about where they are.
              "&.Mui-focused, &:hover": {
                backgroundColor: s.optionHover,
              },
              '&[aria-selected="true"].Mui-focused, &[aria-selected="true"]:hover':
                {
                  backgroundColor: s.optionSelectedBg,
                },
            },
          },
          noOptions: { fontSize: 14, color: s.muted },
          loading: { fontSize: 14, color: s.muted },
          popupIndicator: { color: s.icon },
          clearIndicator: { color: s.icon },
        },
      },

      MuiMenu: {
        styleOverrides: {
          paper: {
            borderRadius: 12,
            border: `1px solid ${s.paperBorder}`,
            backgroundColor: s.paperBg,
            backgroundImage: "none",
            boxShadow: s.paperShadow,
          },
        },
      },

      MuiMenuItem: {
        styleOverrides: {
          root: {
            fontSize: 14,
            borderRadius: 8,
            color: s.fieldText,
            "&:hover": { backgroundColor: s.optionHover },
            "&.Mui-selected, &.Mui-selected:hover": {
              backgroundColor: s.optionSelectedBg,
              color: s.optionSelectedText,
            },
          },
        },
      },
    },
  });
}
