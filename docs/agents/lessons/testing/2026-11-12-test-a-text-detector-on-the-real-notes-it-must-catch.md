# Test a text detector on the real notes it must catch

- Lesson: Seed a detector's tests with the exact sentences from the incident, such as the last status notes on the tickets that were closed by mistake, not with the words you expect people to write.
- Why: closeout.sh's "proof owed" pattern looked for "needs a human", "awaiting founder" and "founder check". 5 of the 6 notes quoted in #5494 said "Ticket stays open", "Still open on #3473 (person steps)" or "until the founder step", and matched none of those words.
- Source: #5494
