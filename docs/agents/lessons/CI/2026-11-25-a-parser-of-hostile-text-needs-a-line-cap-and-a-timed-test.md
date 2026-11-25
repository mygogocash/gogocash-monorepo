# A parser of hostile text needs a line cap and a timed test

- Lesson: A regular expression that reads text someone else can shape needs a cap on the length of a line it reads, or a proof that it is linear, and a test that reads the largest text at full size within a time limit. Two `\s*` around an optional group take time in the cube of a line that fails to match, and `/\n+$/` takes the square of a run of line feeds that stops before the end. Write the cost before the code that reads such text: no timer of a busy process can fire, its deadline included.
- Why: One line of the model's answer kept the CI reviewer's verdict parser busy past the job's 30 minutes after the paid call. The deadline never wrote its line, so the review was paid for and the ledger showed nothing. About 31 KB was enough, and 100,000 characters would have taken about a day.
- Source: #7008 round 3, finding N1 of the review at 43e4a18 (25 Nov 2026)
