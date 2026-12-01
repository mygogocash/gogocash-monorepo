# Allowlist a folder by what its files do, not by its name

- Lesson: Before a light-review allowlist takes a whole folder, list the folder's files and check what they do. List only the file types that hold data (translation catalogs as JSON, images), and read any code the folder keeps.
- Why: `apps/app/src/i18n/**` sat on the bots-only list as "copy and translations", but the folder holds a hook that fetches the country list and code that reads and writes stored settings. `packages/i18n/**` also covered the package's `package.json`, and the admin icons' SVGs are compiled into React components, so an SVG is read for scripts and event handlers like code, after character references, since `java&#x73;cript:` decodes to a script link.
- Source: #7344 (Greptile security P2s "Bots-only globs sweep executable source" and "Admin icons ship with bots-only review"); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
