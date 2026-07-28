---
type: Index
title: Identity
description: Auth providers, which token to send, and why guard order matters.
tags: [audience:internal, identity]
timestamp: 2026-07-26T00:00:00Z
---

# Identity

How a user proves who they are, and which credential each surface must send.
Sending the wrong token class is the most common cause of 401 noise.

## Concepts

- [auth-providers](./auth-providers.md) — what is offered, what is hidden, LINE sticky callback errors
- [token-precedence](./token-precedence.md) — native sends the backend JWT, not the Firebase ID token
- [guard-ordering](./guard-ordering.md) — auth before rate limiting; `key` + `authenticatedPrincipal` options
- [minipay-siwe](./minipay-siwe.md) — where the SIWE flow lives on the client, and why partner deeplinks stay opaque
