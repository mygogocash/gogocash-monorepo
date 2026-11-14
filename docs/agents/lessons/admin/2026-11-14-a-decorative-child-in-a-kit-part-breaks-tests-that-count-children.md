# A decorative child added to a kit part breaks tests that read its children by position

- Lesson: Before you add an element inside a shared kit part (the gliding underline in `Tabs`, the highlight in `RangeToggle`), search the tests for helpers that read that part's children by position (`childNodes[1]`, `children[0]`) and make them skip `aria-hidden` decoration. The decoration should always be `aria-hidden` and `pointer-events-none`, so assistive tech and clicks never see it.
- Why: The tab underline that glides (`layoutId`) sits inside the current tab. The Brands list test read a tab's count as `link.childNodes[1]`, so on the current tab it read the underline and saw an empty count. Nothing on screen had changed.
- Source: admin motion "Like the app" PR, 14 Nov 2026 (this PR)
