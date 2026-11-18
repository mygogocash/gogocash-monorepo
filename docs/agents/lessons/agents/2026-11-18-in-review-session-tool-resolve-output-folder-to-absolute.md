# In a review session tool

- Lesson: In a review session tool, resolve the output folder to an absolute path before passing it to jest --outputFile, because npm test runs jest in apps/api and resolves a relative path there.
- Why: #6776 review: the first CI-column mutant run wrote no reports (ENOENT), so all 43 jobs read as exit 1 with no counts and had to be re-run.
- Source: #6776 ([6776-56f94d6])
