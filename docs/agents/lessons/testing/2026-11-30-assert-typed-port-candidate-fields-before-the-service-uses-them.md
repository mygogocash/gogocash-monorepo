# Assert typed port candidate fields before the service uses them

- Lesson: Compare the exact projected fields and runtime types in the shared port contract. Seed non-default and missing stored values so hydration defaults are visible in the answer.
- Why: A string candidate ID passed the membership assertions and every recorded replay because later MongoDB calls cast it. The port still promises an ObjectId.
- Source: #7299 (#6403 Part 3, PR B).
