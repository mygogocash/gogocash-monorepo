# Pin moved branchy mappings in port contract cases and adapter mutants

- Lesson: When a move hands a branchy mapping (`null` against missing, or a nullable next id) from a service to an adapter, add port contract cases for every branch and mutate each branch in the adapter.
- Why: Service-spec command assertions stop pinning those branches whenever a test helper rebuilds the command from the port arguments.
- Source: #7009 (`notes/reviews/7009-7cdd589.md`)
