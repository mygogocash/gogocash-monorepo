# Treat a mutant kill that comes only from stand-in hash order as luck

- Lesson: Never count a mutant kill that comes solely from stand-in order swapping: `changedRowsIn` sorts inserted rows by raw JSON before masking, so new-key stand-ins follow hash order.
- Why: In #6968 and #6970, a `?? null -> ?? 0` mutant died only because two jobs in one step swapped stand-in order when their raw hashes flipped, hiding the unpinned field.
- Source: #6968, #6970 (`notes/reviews/6968-7a3f7d0.md`, `notes/reviews/6970-39ce173-firstpass-grok.md`)
