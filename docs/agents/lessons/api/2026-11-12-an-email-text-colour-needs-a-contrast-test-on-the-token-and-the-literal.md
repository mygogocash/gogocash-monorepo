# An email text colour needs a contrast test on the token and on the literal

- Lesson: Measure every text colour an email template can paint, on every surface it can sit on. Read the theme tokens (each text token on the card, the footer and the two soft chips) and scan the template sources for a literal `color: '#rrggbb'` (three digits too), a named colour or an `rgb()`, and for any token a template starts painting that the test does not know. Give a surface a contrast test depends on, such as the footer's off-white, its own token that the template reads.
- Why: The email shell shipped fine print at 4.00:1, a footer grey at 2.83:1 and footer separators at 1.60:1 under a green suite because nothing measured them. The separators were a hard-coded hex beside token-clean greys, so a test of the tokens alone would still have missed them.
- Source: #6277 (card #5725 slice 4.1a)
