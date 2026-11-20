# One port method for two identical reads counts once in the call-site rows

- Lesson: The call-site scan counts call sites in the source, not calls at run time. When a move gives two service methods that sent the same read one adapter method, the module's `calls` drops by one and `movedCalls` counts the shared method once. Say so in the pull request with the arithmetic, so a reviewer does not read the lower count as a call that was lost or left behind.
- Why: In #6402 Part 25a, main's `updateFeaturedTerm` and `deleteFeaturedTerm` each sent `featuredModel.findById(termId).lean().exec()`. Both now call the port's `featuredTerm`, so `admin/search` went from 28 calls to 27, and `movedCalls` reads 11 for the 12 calls of main that moved (FeaturedSearchTerm 7 to 6).
- Source: #6852 (#6402 Part 25a)
