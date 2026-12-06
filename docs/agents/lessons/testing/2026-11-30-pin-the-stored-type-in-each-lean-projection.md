# Pin the stored type in each lean projection

- Lesson: Seed a raw value that the schema would cast for each lean port method. Assert the exact projected value and type on both contract legs.
- Why: On #7321, `findByIdProject` and `findOneSelect` could hydrate and return plain objects while passing the contract because every fixture for their selected fields already had the schema type.
- Source: #7321 (`notes/reviews/7321-0c61110.md` and `notes/reviews/7321-0c61110-firstpass.md`)
