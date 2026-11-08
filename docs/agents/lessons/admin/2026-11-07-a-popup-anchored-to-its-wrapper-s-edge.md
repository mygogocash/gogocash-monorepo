# A popup anchored to its wrapper's edge moves when the wrapper stops growing: open it in the check

- Lesson: Before changing what a flex parent grows (`[&>*]:flex-auto` to `[&>button]:flex-auto`), grep its children for a `relative` wrapper that holds an `absolute ... right-0` menu, and anchor that menu to the button for the narrow layout (`max-md:left-0 max-md:right-auto max-md:top-full`). A width check of closed cards cannot see it: open each menu (`aria-haspopup="menu"`) and measure its items against the viewport.
- Why: On PR #5789 the kit action group stopped stretching every child so a status pill kept its size; Admin users' More wrapper shrank to the 44px button, and its 200px `right-0` menu opened at x -123 to 77 on every phone, with Change countries, Reset password and Remove off-screen, while the page test (happy-dom, no layout) and the width harness (closed cards only) stayed green.
- Source: card #5707 (PR #5789 review round 1, M1)
