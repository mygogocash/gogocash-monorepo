# Keep the generated Prisma client out of git and type the adapter structurally

- Lesson: Keep the generated Prisma client out of git (Fronk's option A, 16 Nov): pass the client to the adapter through a small structural type (`$transaction`, `$executeRaw`, `$queryRaw`, and their `Unsafe` forms), load the generated client in specs after `prisma generate`, and defer the build/image generate step to the wiring (#6408 Part 3b-2).
- Why: Checking in generated Prisma client code bloats git; structural typing decouples the adapter from generated files while specs and builds generate the client where needed.
- Source: #6621, #6408
