# Record compound sort Maps as ordered entries

- Lesson: Encode a driver sort Map as an ordered entry list so structural equality can see swapped compound-sort keys.
- Why: On #7255, `Object.fromEntries` made swapped sort keys replay 14/14. Ordered entries caught the swap in 12 steps.
- Source: #7255
