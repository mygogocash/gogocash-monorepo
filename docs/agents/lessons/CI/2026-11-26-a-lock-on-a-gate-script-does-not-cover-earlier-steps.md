# A lock on a gate script does not cover earlier steps

- Lesson: A lock on a gate script covers only that path. Walk its relative imports and every step that runs before it in the same job. Depot job steps share the workspace, so an earlier unlocked script can rewrite the locked file. To prove a lock-list change loosens no path, show the matcher is any-match and diff both copies over every tracked path, plus spelling controls.
- Why: #7055's review found the lock stop at the script path while an earlier step in the same job could rewrite it.
- Source: #7055 (`notes/reviews/7055-2901a2e.md`)
