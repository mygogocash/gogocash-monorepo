# A port string id is cast at the visibility audit

- Lesson: When a catalogue port returns a string `_id` and `auditCatalogueVisibility` still types `CatalogueVisibilityRow._id` as `Types.ObjectId`, cast the rows at the service call. Do not import `ObjectId` back into the service, and do not change the helper.
- Why: The audit only stores `String(row._id)` (`catalogue-visibility.ts`). After Optimise moved, hide rows are strings, and TypeScript rejects the assignment. Rewriting the helper would touch every caller. Putting `ObjectId` back in the service would leak bson across the port.
- Source: #6397
