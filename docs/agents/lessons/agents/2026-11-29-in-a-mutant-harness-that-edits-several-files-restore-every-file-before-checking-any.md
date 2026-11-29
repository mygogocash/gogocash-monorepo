# In a mutant harness that edits several files, restore every file before checking any

- Lesson: In a mutant harness that edits more than one file, restore every file before checking any of them.
- Why: On #6926 the first fix-proof run checked the contract while the stand-in was still mutated, and the status check stopped the batch on a false alarm (all files equalled HEAD).
- Source: #6926 (`notes/reviews/6926-ed7b863.md`)
