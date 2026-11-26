# Read one cache restore on each side of a setting change

- Lesson: After a cache setting change, read one restore on each side of the change before you trust an earlier probe. A toggle can make later restores miss every entry saved before it.
- Why: On 25 Nov every Depot CI restore after the 03:06Z Actions-cache toggle missed every entry saved before it. #7017's review recorded that.
- Source: #7017 (`notes/reviews/7017-7ce4d59.md`)
