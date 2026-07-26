---
type: Index
title: Platform
description: Toolchain and datastore facts that bite regardless of which app you are in.
tags: [audience:internal, platform]
timestamp: 2026-07-26T00:00:00Z
---

# Platform

Cross-cutting engineering facts — the monorepo toolchain and the database
underneath everything.

## Concepts

- [mongo-ops](./mongo-ops.md) — the kernel/glibc trap that crashes Railway Mongo
- [workspaces](./workspaces.md) — npm hoisting and module-resolution failures
- [typescript](./typescript.md) — TypeScript versions differ per workspace
- [backups](./backups.md) — what each backup layer covers, and the offsite gap
