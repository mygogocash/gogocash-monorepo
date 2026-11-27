# A literal grep misses a wildcard mention

- Lesson: A literal grep for retired host names misses wildcard mentions such as `` `*-staging` ``. Search for the wildcard text as well as each literal name.
- Why: #7038's `app-staging|admin-staging` grep found every literal use and missed "use the `*-staging` hosts" in the environments note.
- Source: #7038 (`notes/reviews/7038-fbb4998.md`)
