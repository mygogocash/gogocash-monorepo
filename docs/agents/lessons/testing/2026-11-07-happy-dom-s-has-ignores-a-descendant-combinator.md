# happy-dom's `:has()` ignores a descendant combinator inside it

- Lesson: To test the DOM state a CSS `:has(A B)` rule reads, run the inner selector with `element.querySelector("A B")`, not `element.matches(":has(A B)")`.
- Why: In happy-dom 21, `matches(":has([data-panel-layer] .nothing)")` answers true for an element with no such descendant, so a test of "no open panel" fails on code that works in every browser (the side panel's reserved strip, #5788 review round 1, L1).
- Source: card #5707 (S14, review round 1 L1 on #5788)
