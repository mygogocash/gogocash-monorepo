# Design QA — shared Wallet / Quest section tabs

## Evidence

- Source visual truth: `/tmp/codex-remote-attachments/019fdf7c-bec4-7853-bad7-e5e0c781f1eb/AA09F034-EC17-4E50-B680-1F44E38DC10A/1-Photo-1.jpg`
- Rendered implementation: `/tmp/gogocash-quest-current-393x852.png`
- Full-view comparison input: `/tmp/gogocash-tabs-full-comparison.png`
- Focused tab-region comparison input: `/tmp/gogocash-tabs-focused-comparison.png`
- Source pixels: 589 x 1280. The source is approximately 1.5x density and was Lanczos-normalized to 393 x 852 for comparison.
- Implementation pixels / CSS viewport: 393 x 852 at device scale factor 1.
- State: light theme, mobile `/quest`, fixture data, `How to score!` selected, persistent bottom navigation visible.

The two full screens intentionally contain different route content: the source is Wallet and the implementation is Quest. The visual target is the three-item folder-tab region, so the focused, normalized side-by-side comparison is the fidelity authority.

## Findings

- No actionable P0, P1, or P2 differences.
- Fonts and typography: labels use the app's existing UI family and caption scale; active/inactive weight and single-line truncation preserve the source hierarchy. Full accessible labels remain available when narrow screens truncate visually.
- Spacing and layout rhythm: equal-width segments, gentle top radii, 44-point minimum targets, restrained gaps, and the continuous baseline match the Wallet pattern. Quest keeps its existing 16-point content grid while the photographed Wallet surface has a larger account-card inset; this is an expected route-container difference, not component drift.
- Colors and tokens: light-theme card/field surfaces, muted inactive copy, teal active copy, and the teal active edge match the source intent. Dark-theme values use existing semantic tokens rather than hard-coded light colors.
- Image quality and asset fidelity: the tab control requires no image assets. No emoji, CSS illustration, handcrafted SVG, or placeholder asset was introduced. Existing Quest imagery remains sharp and correctly cropped.
- Copy and content: Quest correctly substitutes `How to score!`, `Task`, and `Leaderboard` for Wallet transaction labels while preserving the same visual grammar.
- Accessibility and interaction: the rendered control exposes `tablist` / `tab` semantics and selected state. All three tabs selected correctly; keyboard focus now uses the product's teal border instead of the browser/OS accent color. Active Quest reselect scrolled the page from 620 px to the top, and a second reselect completed the refresh path.
- Responsive/polish: no clipping, overlap, awkward wrapping, or persistent-control obstruction was visible at 393 x 852.

## Browser verification

- Primary interactions tested: selected Task, selected Leaderboard, scrolled the route, reselected Quest to return to top, then reselected Quest again to exercise refresh.
- Console errors checked: 0.
- The full-view capture was inspected for layout, persistent navigation, image crop, spacing, and contrast. The focused comparison was inspected for tab geometry, typography, color, baseline, and active-state fidelity.

## Comparison history

- Pass 1: normalized source and implementation, then compared both full-view and focused tab-region inputs. No P0/P1/P2 finding was identified, so no visual correction iteration was required.
- The post-click diagnostic capture exposed the browser/OS accent focus ring. Review follow-up replaced it with a theme-aware teal border while preserving an obvious keyboard focus state.

## Follow-up polish

- None required for this scope.

final result: passed
