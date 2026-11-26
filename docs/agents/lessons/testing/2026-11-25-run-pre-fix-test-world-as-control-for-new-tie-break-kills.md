# Run the pre-fix test world as a control before counting a tie-break kill

- Lesson: Before crediting a newly added tied pair with a tie-break kill, run the same mutant against the pre-fix test world as a control.
- Why: On `#6984`, controls `CTL1` and `CTL13` (pre-fix contract with `_id: -1` and `updatedAt: -1`) passed 176/176 and 177/177, proving the new tied pair is what kills.
- Source: #6984 (`notes/reviews/6984-15b2bcf.md`)
