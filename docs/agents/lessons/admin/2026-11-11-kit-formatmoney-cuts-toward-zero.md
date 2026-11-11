# The redesign kit formatMoney cuts toward zero

- Lesson: Cite `formatMoney` in `apps/admin/src/redesign/format.ts` as a cut to 2 decimals toward zero. `1234.567` prints `1,234.56`. The half-up inside `minorOfDecimal` applies only to the 9th decimal digit, a millionth of a satang, so float noise does not drop a satang. It does not round `1.239` to `1.24`. A missing currency argument still defaults to `THB`.
- Why: The redesign-page skill still said the kit rounds half-up after the formatter was changed to cut, including amounts above 68 million. An agent that then formats with `toFixed` reprints the #5186 result, `1,234.57`.
- Source: #5307
