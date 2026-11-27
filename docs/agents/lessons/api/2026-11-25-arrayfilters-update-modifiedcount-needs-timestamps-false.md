# Set timestamps: false or use another signal for arrayFilters modifiedCount guards

- Lesson: Pass `{ timestamps: false }` on an `arrayFilters` write (or use a different signal) when code checks `modifiedCount` to detect whether any array element actually changed.
- Why: With schema `timestamps: true`, `modifiedCount` from an `arrayFilters` update is `1` whenever the parent document matches because Mongoose adds `updatedAt` to `$set`.
- Source: #7009 (`notes/reviews/7009-7cdd589.md`)
