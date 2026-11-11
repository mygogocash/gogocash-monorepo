# GoGoCash Mobile Design System Specs

This document defines the typography, color system, spacing, radius, shadows, and motion properties for the GoGoCash native mobile app, matching the Next.js staging web client.

**Implementation:** Light values below map to `lightColors` in `src/theme/colorPalettes.ts`. Dark mode uses a parallel `darkColors` palette via `ThemeProvider` — see **[dark-mode.md](./dark-mode.md)** for the full token list, migration patterns, and agent conventions. Static `tokens.colors` remains `lightColors` for legacy parity tests.

---

## 1. Visual Colors (light baseline)

| Category | Token | HEX Code | Purpose / Application |
| :--- | :--- | :--- | :--- |
| **Surfaces** | `bg-background` | `#F6F6F6` | Default viewport and main page background |
| | `text-default` | `#3B3B3B` | Default text color for body, descriptions, labels |
| | `surface-card` | `#FFFFFF` | Core panel background for lists, modals, cards |
| | `surface-muted` | `#F6F6F6` | Inactive headers, disabled controls |
| | `surface-strong` | `#D8F8EF` | Success/badge background highlights |
| **Brand Colors** | `gc-primary` | `#00CC99` | Brand primary Mint; buttons, indicators, tabs |
| | `gc-primary-strong` | `#00AA80` | Tap states, hover darks, prominent highlights |
| | `gc-primary-soft` | `#D8F8EF` | Light background panels, selected list cells |
| | `gc-accent` | `#005D46` | Deep accent green; page titles, large bold kickers |
| | `gc-accent-soft` | `#007D5E` | Subtitles, intermediate headers, dark text |
| **Text Shades** | `gc-text-muted` | `#7F7F7F` | Description labels, placeholder hints |
| | `gc-text-soft` | `#989898` | Helper/validation notes, light grey text |
| **Borders** | `gc-border` | `#E4E4E4` | Standard card dividers and text input lines |
| | `gc-border-strong` | `#D8E2D9` | Heavy separators, card contours |
| | `gc-border-mint` | `#B7E7DB` | Success alerts, primary active input outline |
| **Utility** | `gc-danger` | `#CD0D0D` | Error text, verification alerts, delete buttons |
| | `gc-warning` | `#FFD700` | Warning, yellow highlights, star elements |
| | `gc-success` | `#00A148` | Success badges, green positive text |

### 1.1 Dark theme mapping (`ThemeColors`)

The customer app resolves appearance at runtime. Use these mappings when authoring themed styles (`useThemedStyles` + `create*Styles(colors)`):

| Light / web token (§1) | `ThemeColors` key | Dark surface (draft) |
| :--- | :--- | :--- |
| `bg-background` / `surface-muted` | `background` | `#0F1110` |
| `text-default` | `ink` | `#E8ECEA` |
| `surface-card` | `card` | `#1A1F1D` |
| input / control fill on card | `field` | `#121615` |
| subtle inset (`#FAFAFA`) | `fieldMuted` | `#161B19` |
| `gc-text-muted` | `muted` | `#9AA3A0` |
| `gc-border` | `border` | `#2A302E` |
| `gc-primary` | `primary` | `#00CC99` (unchanged) |
| `gc-primary-soft` | `primarySoft` | `#0D3D32` |
| hyperlinks | `link` | `#5B9BFF` |

Brand mint greens (`gc-primary`, `gc-primary-strong`) stay on-brand in both themes; invert surfaces and body text, not the primary CTA color.

---

## 2. Typography Hierarchy

| Rule | English (DM Sans) | Thai (Anuphan) | Weight / Case |
| :--- | :--- | :--- | :--- |
| **Page Title** | `32px` | `32px` | Extra Bold (`800`) |
| **Section Title** | `24px` | `24px` | Bold (`700`) |
| **Card Title** | `16px` | `16px` | Semi-Bold (`600`) |
| **Body Text** | `14px` | `14px` | Medium (`500`) |
| **Caption Text** | `12px` | `12px` | Regular (`400`) |
| **Kicker / Label** | `11px` | `11px` | Bold (`700`), UPPERCASE, tracking `0.18em` |

---

## 3. Shapes and Shadows

- **Small Radius (`radii.sm`)**: `8px` — Used for category chips, tag badges, small buttons.
- **Medium Radius (`radii.md`)**: `16px` — Used for standard brand lists, search bars, text boxes, and cards.
- **Large Radius (`radii.lg`)**: `24px` — Used for landing slides, promo panels, profile dashboards, and modals.
- **Pill Radius**: `999px` — Used for action pills, copy links, social rows, and bottom tabs.

### Shadows
- **Card Shadow**: `0 4px 10px rgba(0, 0, 0, 0.1)`
- **Header/Footer Shadow**: `0 4px 16px rgba(0, 0, 0, 0.05)`
- **Bottom Navigation Active Glow**: Soft shadow offset with light mint glow.

### Brand cards
- Shared component: `src/components/BrandCard.tsx` — `size="L"` (Top Brands, coupon chip + heart) and `size="S"` (compact rails/grids).
- Cashback line copy: **`Cashback upto {rate}%`** (`webDesignParity.cashbackLabel` + i18n) — no space in "upto".

---

## 4. Spacing and Breakpoints

Source of truth: `mobileShellLayout` in `src/design/webDesignParity.ts`.

- **Breakpoint Desktop (`desktopBreakpoint`)**: `1024px`
- **Breakpoint Tablet (`tabletBreakpoint`)**: `768px`
- **Content Max Width (`contentMaxWidth` / `desktopContentMaxWidth`)**: `1440px` — centered shell column on wide desktop web previews; header/footer break out to full viewport width
- **Tablet content cap (`tabletContentMaxWidth`)**: `720px`
- **Bottom Nav Max Width (`bottomNavMaxWidth`)**: `448px` (horizontally centered on phone/tablet)
- **Canvas widths (fixed content per device class)**: mobile `430px`, tablet `820px`, desktop `1280px`
- **Desktop header**: `80px` tall (`desktopHeaderHeight`); sub-nav `56px` (`desktopSubNavHeight`)
- **Home desktop rhythm**: top gap `64px` (`desktopHomeTopGap`), section stack gap `40px` (`desktopHomeStackGap`), footer lead-in margin `40px` + inner padding `56px` (`desktopFooterTopMargin` / `desktopFooterTopPadding`)
- **Mobile home stack gap (`contentTopGap`)**: `24px`
- **Safe Area Top Gap**: `Math.max(8, insets.top + 8)`
- **Safe Area Bottom clearance**: `Math.max(14, insets.bottom + 8)`

---

## 5. Motion and Interactions

### Interaction Variables
- **Fast Duration**: `140ms`
- **Base Duration**: `220ms`
- **Emphasis Duration**: `320ms`
- **Standard Easing**: `cubic-bezier(0.4, 0, 0.2, 1)`
- **Spring Overshoot Easing**: `cubic-bezier(0.34, 1.56, 0.64, 1)`

### Expected Animations
1. **Pills & Buttons**: Tap feedback scales down marginally (`scale: 0.97`) over `140ms`.
2. **Carousel Swiping**: Slides spring into place gently.
3. **Sub-page Transitions**: Sidebar routes fade and translate horizontally by `6px` using standard easing.
4. **Loading Skeletons**: Standard shimmer opacity pulses slowly.

---

## 6. Design guide kit (`src/design/guide/`)

The building blocks the owner approved with the design guide on 8 Oct 2026. Every page in the new design draws with them, on phones and on the web (react-native-web). Colours come from `useGuide()` (day or night), and type sizes, line heights, shadows and rounding from `guideTokens.ts`. This section is the kit's props table, the input for the component catalogue (#3358). Renaming the `Guide` parts belongs to #3351.

### 6.1 Touch and spoken-name rules

- **44pt for anything a finger touches** ([UI_DESIGN_SYSTEM.md](../../../docs/UI_DESIGN_SYSTEM.md), section 1). A control drawn smaller reaches 44pt with `hitSlop` on phones. react-native-web ignores `hitSlop` on `Pressable`, so on the web the drawn box is the target; keep it at least 24pt (`MINIMUM_TAP_TARGET`, WCAG 2.2 SC 2.5.8).
- **A spoken name and a role on every control.** The name is an `accessibilityLabel` that is never empty, or the words drawn inside the control. An icon-only control always takes an `accessibilityLabel`, and never from an optional prop. A control hidden from screen readers (`accessible={false}`, `aria-hidden`, `accessibilityElementsHidden` or `importantForAccessibility`) needs a stated reason.
- **Only margins and alignment go into a kit part's `style`.** A style that sets a part's size (height, width, a minimum, a maximum or a transform) can undo its 44pt floor.
- **The check.** [guide-kit-touch-targets.test.ts](../src/__tests__/guide-kit-touch-targets.test.ts) finds every file in the kit folder by pattern (`.ts`, `.tsx`, `.js` and `.jsx`) and reads each control's size, slop, words, role and hiding props with the TypeScript compiler. A control is any Pressable, Touchable, TextInput, Switch or Link, and anything with a press, click, touch, href or value-change handler or an interactive role. It fails a control under 44pt, one without a spoken name or role, one hidden from screen readers without a reason, and a kit file that passes a kit part a style setting its size. Three controls are listed with a reason, each pinned to the exact problems that reason covers: the sheet's dim backdrop, the share tile (sized by the tile its caller passes) and the search field (open point in 6.5). The check also fails when a component or hook in 6.2 or 6.3 has no row of its own here.

### 6.2 Components

Sizes are in points. "Slop" is the `hitSlop` added on each side on phones. Props without a note are required.

#### Buttons, links and rows (`GuideControls.tsx`)

| Part                 | Props                                                                                                                                                                                                                                 | States                                                                                   | Accessibility and touch size                                                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GuideButton`        | `label`, `onPress`; optional `kind` (`main` by default, `outline`, `bandBig`, `bandSmall`), `icon`, `count` (outline only), `disabled`, `loading`, `accessibilityLabel`, `style`, `testID`                                            | Pressed (the pressed colour fades in), disabled, loading (a spinner, `<testID>-spinner`) | Role `button`; name `accessibilityLabel`, else `label`; busy while loading. 52 tall, or 40 (`bandSmall`) with 2 slop above and below; 8 slop at the sides |
| `GuideRoundButton`   | `accessibilityLabel`, `icon`, `onPress`; optional `iconSize` (20 by default, or 24), `tone` (`surface` by default, `white`, `onBand`), `testID`                                                                                       | Pressed (a Line or Surface tint; none on the band)                                       | Role `button`; icon-only, so the label is required. 44 by 44                                                                                              |
| `GuideSection`       | `title`, `children`; optional `action` (`label`, `onPress`), `testID`                                                                                                                                                                 | None                                                                                     | The title has role `header`; the action is a `GuideTextLink`                                                                                              |
| `GuideTextLink`      | `label`, `onPress`                                                                                                                                                                                                                    | Pressed                                                                                  | Role `link`; name: its words. One 20pt line with 12 slop above and below and 8 at the sides; on the web the 20pt line is the target                       |
| `GuideIconDisc`      | `icon`; optional `size` (40 by default, or 56)                                                                                                                                                                                        | None                                                                                     | Drawing only, not a control                                                                                                                               |
| `GuideMenuRow`       | `icon`, `label`, `onPress`; optional `accessibilityLabel`, `badge`, `end` (an icon, `ChevronRight` by default, or `null`), `endSize` (16 by default, or 20), `labelTestID`, `last`, `tone` (`default`, or `danger`: red, no end mark) | Pressed (a Surface tint and a small shrink)                                              | Role `button`; name `accessibilityLabel`, else `label`. At least 52 tall                                                                                  |
| `GuideEmptyState`    | `icon`, `title`, `line`                                                                                                                                                                                                               | None                                                                                     | Not a control; screen readers read the title and the line                                                                                                 |
| `GuideShopNowButton` | `label`, `onPress`; optional `testID`                                                                                                                                                                                                 | Pressed                                                                                  | Role `link`; name `label`. 52 tall                                                                                                                        |
| `GuideSwitch`        | `on`; optional `testID`                                                                                                                                                                                                               | On, off (the knob slides; at once with Reduce Motion)                                    | Drawing only: the row around it is the control, with role `switch` and its state. Drawn 51 by 31                                                          |

#### Tabs, search and pills (`GuideBlocks.tsx`)

| Part             | Props                                                                                                 | States                                                                                    | Accessibility and touch size                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GuideSegmented` | `options` (`label`, `value`), `value`, `onChange`; optional `tone` (`white` by default, or `onBand`)  | Selected (the pill slides to it; a real switch ticks one haptic), pressed (the words dip) | Role `tablist`; each tab has role `tab`, its label as name and a selected state (`aria-selected` on the web). Tabs 36 tall with 4 slop above and below, none at the sides                                                                                                                                                                                                                            |
| `GuideSearch`    | `value`, `onChange`, `placeholder`                                                                    | Empty, typing (a clear button shows)                                                      | The field's name is the placeholder; the clear button has role `button` and the name "Clear search". Pill 44 tall; clear button 20 by 20 with 12 slop. The field itself is one 20pt line (6.5)                                                                                                                                                                                                       |
| `GuidePill`      | `icon`, `label`, `onPress`; optional `testID`                                                         | Pressed (a Surface tint)                                                                  | Role `button`; name: its words. 36 tall with 4 slop above and below                                                                                                                                                                                                                                                                                                                                  |
| `GuideCopyPill`  | `value`                                                                                               | Copy, copied (a tick and "Copied" for 2 seconds, one haptic)                              | Role `button`; name "Copy" and the value. 28 tall with 8 slop above and below                                                                                                                                                                                                                                                                                                                        |
| `GuideTintTop`   | `header`, `card`                                                                                      | None                                                                                      | Layout only: the tint band runs under the status bar and the card hangs 96 into the page                                                                                                                                                                                                                                                                                                             |
| `GuideMoneyCard` | `amount`, `currency`, `label`, `subLabel`, `subValue`; optional `action` (`icon`, `label`, `onPress`) | Amounts shown, hidden (the eye after the label; both figures read `*****`, the unit kept) | The eye: role `button`, named "Hide balance" or "Show balance" (the name alone tells the state, no pressed state); a 44 by 44 box with -6 margins around the drawn 32 circle, so the web gets 44 too. The action is a `GuideButton` of kind `bandSmall` and stays as it is. Test IDs `guide-money-card`, `guide-money-amount`, `guide-money-sub-amount`, `guide-money-eye`, `guide-money-eye-circle` |
| `GuideMoneyText` | `value` and any `GText` prop                                                                          | Shown, hidden (`฿*****` or `***** THB` while the money card's eye hides amounts)          | Words only. A hidden figure is spoken "Amount hidden", never the asterisks (an image with that name on the web)                                                                                                                                                                                                                                                                                      |

#### Sheets (`GuideSheet.tsx`, `GuideShareSheet.tsx`)

| Part                   | Props                                                                                                                                                                                                             | States                                                                                                                     | Accessibility and touch size                                                                                                                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GuideSheet`           | `children`, `onClose`, `visible`; optional `title`, `centerTitle`, `fromTop` (a tall sheet whose body scrolls), `gap` (16), `headGap`, `keyboardShouldPersistTaps`, `onDismissed`, `paddingBottom` (32), `testID` | Opening (slides up on the sheet spring), open, closing (slides down and takes no taps), closed; at once with Reduce Motion | The title has role `header`; the close button is a `GuideRoundButton` named "Close", 44 by 44. A tap on the dim backdrop closes the sheet; the backdrop is hidden from screen readers. Android's back button closes it too |
| `GuideSheetPresence`   | `children` (the sheet, or nothing)                                                                                                                                                                                | Present, leaving (a removed sheet stays until it has slid out)                                                             | Draws nothing of its own                                                                                                                                                                                                   |
| `GuideShareSheet`      | `message`, `title`, `url` (or `null` for words only), `onClose`; optional `onShared`, `rewardLine`, `platformOs`, `testID` (`guide-share-sheet`)                                                                  | Open, copied (the Copied pill shows)                                                                                       | A `GuideSheet` with a centred title; each channel is a `GuideShareTile`                                                                                                                                                    |
| `GuideShareChannelRow` | `channels`, `onSend`; optional `children` (the caller's own tiles)                                                                                                                                                | None                                                                                                                       | LINE first, then Messenger, Facebook, Copy link and More, each a `GuideShareTile` with its own name                                                                                                                        |
| `GuideShareTile`       | `label`, `name`, `onPress`, `tile`                                                                                                                                                                                | Pressed (a small shrink)                                                                                                   | Role `button`; name `label`. As tall as the tile its caller passes (56) plus its name: 80                                                                                                                                  |
| `GuideSharePreview`    | `message`, `url`; optional `children`                                                                                                                                                                             | None                                                                                                                       | Words only: what the friend gets, then the link                                                                                                                                                                            |
| `GuideShareReward`     | `line`                                                                                                                                                                                                            | None                                                                                                                       | Words only. Test ID `guide-share-reward`                                                                                                                                                                                   |
| `GuideShareCopiedPill` | None                                                                                                                                                                                                              | None                                                                                                                       | A polite live region (Android and the web): "Copied" is announced                                                                                                                                                          |

#### Tiles, cards and shops (`GuideCouponCard.tsx`, `GuideServiceTile.tsx`, `GuideShops.tsx`)

| Part               | Props                                                                                    | States                                                                       | Accessibility and touch size                                                                                                 |
| ------------------ | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GuideCouponCard`  | `coupon`, `logo` (or `null`); optional `onPress`, `tint`                                 | Usable, not yet usable (no `onPress`: a disabled button that looks the same) | Role `button`; name: its words (the deal, the name, the end date). 148 by 168                                                |
| `GuideServiceTile` | `label`, `onPress`, `rate` (or `null`), `service`; optional `lines` (1 by default, or 2) | Live, soon (faded and disabled)                                              | Role `button`; name: the label with the rate, or with "Coming soon". A quarter of the row; its 52 circle sets the height     |
| `GuideHeart`       | `brand`                                                                                  | Saved, not saved (saving pops the red fill; taking it off is quiet)          | Role `button`; name "Add to favorites" or "Remove from favorites"; selected while saved. A 20 heart in a 44 by 44 touch area |
| `GuideSavedHeart`  | `kind`, `refId`                                                                          | As `GuideHeart`                                                              | As `GuideHeart`; it saves the shop or product itself, not its brand                                                          |
| `GuideLogoTile`    | `brand`                                                                                  | Pressed (a small shrink)                                                     | Role `link`; name: the brand. 96 wide with a 96 logo and a heart in its corner                                               |
| `GuideLogoRow`     | `brands`                                                                                 | None                                                                         | A sideways row of `GuideLogoTile`s, 12 apart                                                                                 |

#### Bottom bar (`GuideDock.tsx`)

| Part        | Props                                                                           | States                                                  | Accessibility and touch size                                                                                   |
| ----------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GuideDock` | `activeRouteId` (none outside the four tabs), `bottomInset`, `items`, `onPress` | Selected tab (the stadium slides and the new icon pops) | Role `tablist` named "Main menu"; each tab has role `tab`, its name and a selected state. Bar 62 tall, tabs 54 |

#### Words, figures and motion (`GuideText.tsx`, `GuideAnimatedNumber.tsx`, `GuideCollapse.tsx`, `GuideMotion.tsx`, `GuideGradient.tsx`)

| Part                  | Props                                                                                                            | States                                                              | Accessibility and touch size                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `GText`               | `size` (10, 12, 14, 16, 20, 22, 28 or 44); optional `bold`, `color`, `style` and any `Text` prop                 | None                                                                | Words, read as written; the line height comes from `GUIDE_LINE` (14 draws 20 tall). Pass `accessibilityRole="header"` for a title |
| `GuideAnimatedNumber` | `value`, `size`; optional `durationMs`, `format`, `memoryKey`, `reward` and any `GText` prop                     | Counting, settled; at once with Reduce Motion                       | Screen readers get the final figure, not the steps                                                                                |
| `GuideGainPop`        | `amount`, `color`; optional `size` (16), `style`                                                                 | Rises and fades once                                                | Decorative and hidden from screen readers; nothing with Reduce Motion                                                             |
| `GuideProgressBar`    | `color`, `fraction` (0 to 1), `height`, `track`; optional `memoryKey`, `testID`                                  | Filling                                                             | Role `progressbar` with `aria-valuenow` from 0 to 100                                                                             |
| `GuideCollapse`       | `open`, `children`; optional `testID`                                                                            | Open, closing (takes no taps), closed (the content leaves the tree) | Closed content is not in the tree, so screen readers skip it; at once with Reduce Motion                                          |
| `GuideChevron`        | `color`, `open`; optional `size` (20 by default, or 16)                                                          | Down when closed, up when open                                      | Drawing only                                                                                                                      |
| `GuideFadeIn`         | `animate`, `children`; optional `gap`, `testID`                                                                  | Fading in, shown                                                    | Motion only; at once with Reduce Motion                                                                                           |
| `GuidePopIn`          | `children`, `from`, `pop`; optional `spring` (`snappy` by default, or `bouncy` for good news), `style`, `testID` | Pops in once                                                        | Motion only                                                                                                                       |
| `GuideSpinIn`         | `children`, `spin`; optional `testID`                                                                            | Spins in once                                                       | Motion only; at once with Reduce Motion                                                                                           |
| `GuideSelectedFill`   | `color`, `radius`, `selected`; optional `borderColor`, `edgeWidth` (1), `outset` (0), `style`, `testID`          | Selected, not selected (the fill fades)                             | Drawing only; takes no taps                                                                                                       |
| `GuideGradientFill`   | `stops`; optional `angle` (135)                                                                                  | None                                                                | Drawing only; takes no taps                                                                                                       |

### 6.3 Hooks

| Hook                        | File                        | Takes                                                                        | Gives                                                                                    |
| --------------------------- | --------------------------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `useGuide`                  | `useGuide.ts`               | Nothing                                                                      | The palette for the theme: `GUIDE` by day, `GUIDE_DARK` at night                         |
| `useGuideIsDark`            | `useGuide.ts`               | Nothing                                                                      | True at night, when the `guideDark` design mix is on                                     |
| `useGuideSoftCardStops`     | `useGuide.ts`               | Nothing                                                                      | The mint invite card's gradient stops for the theme                                      |
| `useGuideStyles`            | `useGuide.ts`               | A factory from the palette                                                   | Styles rebuilt when the theme or the font changes                                        |
| `useGuideCopiedFlag`        | `GuideBlocks.tsx`           | Nothing                                                                      | `[copied, flagCopied]`: true for 2 seconds after `flagCopied()`                          |
| `useGuideRing`              | `GuideMotion.tsx`           | Nothing                                                                      | `ring()` and the bell's swing `style`; still with Reduce Motion                          |
| `useGuideServiceRates`      | `GuideServiceTile.tsx`      | Nothing                                                                      | Today's best rate overall and in Travel (`all`, `travel`)                                |
| `useGuideShareSend`         | `GuideShareSheet.tsx`       | `message`, `url`, `onCopied`, `onShared`                                     | A function that sends to one channel; it falls back to the phone's sheet, then to a copy |
| `useGuideShareSheet`        | `GuideShareSheet.tsx`       | Nothing                                                                      | `open(options)` and the `sheet` element to place at the screen's root                    |
| `useGuideSheetPresence`     | `GuideSheet.tsx`            | Nothing                                                                      | The presence a sheet sits in, or `null`                                                  |
| `useGuideSheetMotion`       | `GuideSheet.tsx`            | `visible`, `onDismissed`                                                     | The slide and dim values, for a sheet that draws its own layout                          |
| `useGuideTopBrandsResource` | `GuideShops.tsx`            | `limit`                                                                      | The recommended shops and the resource status                                            |
| `useGuideTopBrands`         | `GuideShops.tsx`            | `limit`                                                                      | The recommended shops                                                                    |
| `useGuideFavoriteToggle`    | `useGuideFavoriteToggle.ts` | Nothing                                                                      | `(id, sourceSection)`: flips a heart, then shows the saved or failed pop-up              |
| `useCountUp`                | `useCountUp.ts`             | `target`; optional `durationMs`, `instant`, `memoryKey`, `paintMs`, `reward` | The figure to show this frame and the latest gain                                        |
| `useAnimatedFraction`       | `useCountUp.ts`             | `target`; optional `durationMs`, `from`, `memoryKey`                         | A shared value that eases to the target                                                  |
| `useSlidingThumb`           | `useSlidingThumb.ts`        | The active value                                                             | `measure`, `slideTo`, `measured` and the sliding surface's `style`                       |

### 6.4 Tokens and models

| Name                                                                                                                 | File                                                                                                                                                                 | What it is                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GUIDE`, `GUIDE_DARK`, `GUIDE_ON_BAND`                                                                               | `guideTokens.ts`                                                                                                                                                     | The day, night and on-band palettes                                                                        |
| `GUIDE_LINE`                                                                                                         | `guideTokens.ts`                                                                                                                                                     | The 8 type sizes and their line heights                                                                    |
| `GUIDE_SHADOW`, `GUIDE_ROUND`, `GUIDE_EDGE`                                                                          | `guideTokens.ts`                                                                                                                                                     | The lift and button shadows, full round (999) and the page edge (16)                                       |
| `GUIDE_BAND_STOPS` and the other `*_STOPS`                                                                           | `guideTokens.ts`                                                                                                                                                     | Gradient stops for bands, cards and the Shop now button                                                    |
| `guideButtonWords`, `guideButtonIcon`                                                                                | `guideTokens.ts`                                                                                                                                                     | The soft edge on white words and icons on the main green                                                   |
| `GUIDE_DOCK_HEIGHT`, `GUIDE_SHEET_CLOSE_MS`, `GUIDE_SHARE_ROUND_TILE`, `GUIDE_SERVICE_SOON_ICON`, `GUIDE_RING_SWING` | The part's own file                                                                                                                                                  | The bar's 62 height, the sheet's close time, the 56 share tile, the faded icon colour and the bell's swing |
| Helpers                                                                                                              | `guideChevronAngle` (`GuideCollapse.tsx`), `cssAngleLine` (`GuideGradient.tsx`), `guideServiceIcon`, `guideServiceHref`, `guideServiceRate` (`GuideServiceTile.tsx`) | The arrow's angle, a CSS gradient angle as a line, and a service tile's icon, link and rate                |
| Models                                                                                                               | `countUpModel.ts`, `guideSegmentedModel.ts`, `guideShareModel.ts`, `guideSheetModel.ts`, `guideDockGlass.ts`, `guideGradientEdge.ts`, `guideStopColor.ts`            | Plain logic the parts use, with no drawing of its own                                                      |
| Copy                                                                                                                 | `guideShareCopy.ts`, `guideToastCopy.ts`                                                                                                                             | The share sheet's and the pop-ups' English keys; the mobile overlays carry Thai and Vietnamese             |

### 6.5 Gaps and open points

- **No missing part blocks a screen today.** A loading skeleton or a plain text field joins the kit only when a screen needs one, drawn from the guide (#3352, item 3).
- **The search field is one 20pt line inside the 44pt pill** (`GuideSearch`). A tap on the pill above or below the words does not focus it. Stretching the field to the pill is a size change, so it waits for the owner and a device check.
- **`GuideHeart` sits inside `GuideLogoTile`'s pressable.** VoiceOver may not reach a control nested in another, so on iOS the heart may be out of a screen reader's reach. It needs a device check; then either move the heart out of the tile's pressable or give the tile an accessibility action for it.
- **On the web, `hitSlop` does nothing.** `GuideTextLink` (20 tall) and the search clear button (20 by 20) are drawn under 24pt there. WCAG 2.2 SC 2.5.8 then relies on its spacing exception (a 24pt circle centred on each of them must not reach another target), so check that at each use, or raise the drawn box to 24pt after a screenshot check.

---

**See also:** [dark-mode.md](./dark-mode.md) — runtime palette and migration patterns.
