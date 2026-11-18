# Model a served runtime's module set from its entry's bare imports plus their closure

- Lesson: Model a served runtime's module set from its entry's bare imports plus their closure, not from package.json dependencies: apps/api imports @nestjs/config at runtime but declares it only in devDependencies, and its image installs dev dependencies.
- Why: The #6781 reachability pins walked dependencies + optionalDependencies + @swc/core, and a mutant giving @nestjs/config a fast-glob path passed both pins.
- Source: #6781 ([6781-f65abc6])
