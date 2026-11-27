# Refuse a non-finite timestamp before a freshness subtract

- Lesson: A freshness check on a timestamp from an API reply must refuse non-finite values, and compare as `!(now - start <= limit)`. `Date.parse("0")` and `Date.parse(0)` are a real date, and a huge number is not "old".
- Why: #7040's delta re-check found `Date.parse("0")` read as 1 Jan 2000 local time, so a bad timestamp looked merely old.
- Source: #7040 (`notes/reviews/7040-b025f10-delta.md`)
