# A lockfile walker must follow a workspace link entry (link

- Lesson: A lockfile walker must follow a workspace link entry (link: true, resolved: packages/x) into the workspace's own entry; a resolver that returns node_modules/<name> stops at the link.
- Why: The #6781 walker reported apps/admin at 391 packages instead of 470 because it never entered packages/admin-mcp.
- Source: #6781 ([6781-f65abc6])
