# Open a dedicated ticket for any operator step deferred at close-out

- Lesson: Never close a ticket with an operator step left "for later"; open a separate tracking ticket for that operator step before closing the build ticket.
- Why: Closing `#2464` deferred applying sponsor indexes on preview and production before shopper traffic, leaving that operator step untracked for 10 weeks until `#6721` uncovered the missing indexes.
- Source: #2464, #6721
