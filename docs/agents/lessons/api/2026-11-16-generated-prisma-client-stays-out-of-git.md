# Keep the generated Prisma client out of git and type the adapter structurally

- Lesson: Keep the generated Prisma client out of git (the founder's option A, 16 Nov): pass the client to the adapter through a small structural type (`$transaction`, `$executeRaw`, `$queryRaw`, and their `Unsafe` forms), load the generated client in specs after `prisma generate`, and defer the build/image generate step to the wiring (#6408 Part 3b-2).
- Why: #6621 first committed the generated client, which reversed a condition of the Prisma decision on #6341 (the generated client stays out of version control). Its review sent the choice to the founder (finding F1), who chose option A on 16 Nov: keep it out.
- Source: #6621, #6408
