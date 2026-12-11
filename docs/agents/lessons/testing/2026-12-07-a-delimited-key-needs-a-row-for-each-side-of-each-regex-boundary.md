# A key matched between delimiters needs a row for each side of each regex boundary

- Lesson: A narrowing read whose regex matches a key between delimiters, such as `(^|\|)\s*<key>\s*(\||$)`, is an `$or` in disguise: each side of each alternation needs a contract row that matches only through it. Store the key as the whole value, as the first part, as a middle part and as the last part, and add a decoy whose part only starts with the key (`<key>9|label`) that must not be answered; then cut each alternation to one side and see an answer fail on every leg.
- Why: In #8027 the tracked-order contract's only piped row put the order last (`checkout-1|<order>`), so cutting the right boundary `(\||$)` to `$` passed the stand-in's contract cases and every MongoDB case, while the helper keys every `|` part, a Shopee checkout id included, so a store that read that way would let a second credit through.
- Source: #8027
