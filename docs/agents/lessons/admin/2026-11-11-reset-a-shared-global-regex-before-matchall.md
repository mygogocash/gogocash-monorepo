# Reset a shared global regex before every matchAll

- Lesson: `String.prototype.matchAll` starts at the source regex's `lastIndex`, and a `.test()` that matched on the same global regex leaves `lastIndex` past 0. Set `lastIndex = 0` before every `matchAll` and after every `.test()` on a pattern that more than one function shares, and pin it with a test that runs the `.test()` first.
- Why: The masked screenshot judged a chosen option with `.test()` on the page's marked-value pattern, then searched the next heading with `matchAll`. That search started past the name, the last check read each text node alone, and a name React rendered as three text nodes was drawn.
- Source: #6098 (review finding H2)
