# Race promotion against both settle takeback and rejected-order void clawback

- Lesson: Because settle reads only pending bonuses and clawback reads only approved ones, test both races: hold a promotion while the other run settles and takes back, and hold a promotion while the friend order flips to rejected and the other run voids the bonus; dropping the promotion's pending guard must fail both.
- Why: On #6817, both scratch races passed 5 of 5 on `main` and head, and dropping the guard caused the void race to turn a voided bonus back to approved.
- Source: #6817 (6817-dd462ee)
