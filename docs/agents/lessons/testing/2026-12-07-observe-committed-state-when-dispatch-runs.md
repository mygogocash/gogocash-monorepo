# Observe committed state when dispatch runs

- Lesson: When a recording pins a post-commit notification, read the affected row through a second connection when the dispatch stand-in receives the notice. Record the state that connection sees.
- Why: Separate command and dispatch logs can both match when a notice moves before commit. The payout-details expiry notice must see the parent already rejected, so it reports a change the member can see.
- Source: #8101
