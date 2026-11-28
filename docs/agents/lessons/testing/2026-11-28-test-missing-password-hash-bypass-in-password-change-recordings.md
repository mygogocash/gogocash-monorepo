# Run a missing-hash bypass mutant on password-change recordings

- Lesson: Run a missing-hash bypass mutant (`user.password ? compare(...) : true`) across password-change recordings and ensure a step stores an admin without a password so the mutant fails.
- Why: Without a recorded step storing an admin lacking a password hash, a session holder could set a password without knowing the old one (`#7105` `OWN1` died only at step 520).
- Source: #7105 (`notes/reviews/7105-ccc558d.md`)
