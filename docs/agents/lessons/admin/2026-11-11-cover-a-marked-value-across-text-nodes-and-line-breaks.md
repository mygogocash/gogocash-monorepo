# Cover a marked value across text nodes and line breaks, not node by node

- Lesson: When a value must be found in the page's text (the screenshot covers each `data-personal` value wherever it shows), match it over the text nodes that sit side by side under one parent and let each space inside the value match any whitespace (`markedSpans` in `maskedCaptureSnapshot.ts`, `personalValuePattern` in `lib/diagnostics/redact.ts`), and merge the bars so one name is one place. Check the finished list once more for the values (`assertNoMarkedValues`) and prove that check by making the cover miss once.
- Why: React renders `{first} {last}` as three text nodes ("Somchai", " ", "Jaidee"), and a name can break over a line or be spaced twice, so a per-node match with one literal space left the name drawn in an unmarked heading while the marked cell was covered. The planted split name in `maskedCaptureSnapshot.test.ts` failed before the fix.
- Source: #5710 (E4)
