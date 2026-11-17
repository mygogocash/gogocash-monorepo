# Read a recording's rows by id, not by the name the step promises

- Lesson: After the first recording run, read every step's answer against the case its name promises, by row id and not by the shown label, and fix the seed before the files are kept. A recording that replays green proves only that the code is stable, never that the case it names happened. Check that a rule's seed is written the way the rule's parser reads it.
- Why: #6463 Part 10's first dedupe recording listed `Zalora` and `Zalora TH - KOL` side by side and passed on replay. The one-card-per-shop rule reads a programme tag only in parentheses (`Zalora TH (KOL) - CPS`), so the two names never grouped and the step pinned no duplicate at all. Reading the ids showed it. With the names fixed, the same step dropped five of eleven rows.
- Source: #6463 Part 10
