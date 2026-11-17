# Generate the Prisma client once before Jest starts

- Lesson: Run `prisma generate` once before Jest starts, or make readers acquire the generate lock too instead of taking a writer-only lock.
- Why: On `#6621` round 2, Prisma 7.10.1's `prisma-client` generator deleted and rewrote every output file during generation, so a writer-only lock let another worker import mid-rewrite.
- Source: #6621 round 2
