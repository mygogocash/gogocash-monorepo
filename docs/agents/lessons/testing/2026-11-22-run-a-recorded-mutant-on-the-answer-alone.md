# Run a recorded mutant on the answer alone

- Lesson: Run each mutant of a recorded spec twice. The second run drops `effects.commands` from both sides, so a predicate that only the command log names is a survivor. Keep the Mongo files on disk: a 1 GB RAM disk fills at about 20 MB per full-spec job and a full disk looks like a kill.
- Why: Twenty-one provisional-score mutants died only because the command text changed. The answers, the rows and the logs stayed the same, which is the part a later reader trusts.
- Source: #6905
