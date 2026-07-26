---
type: Entity
title: Detection event
description: The record produced by a match, whose id must survive into activation.
resource: https://api.gogocash.co/agent/v1/gototrack/match-merchant
tags: [audience:public, gototrack, money-path]
timestamp: 2026-07-26T00:00:00Z
---

# Detection event

Recorded when GoGoCash decides which brand a user is shopping. Produced by
`POST /agent/v1/gototrack/match-merchant`.

## Why it matters

`detectionEventId` is the thread that ties a match to an activation. Activation
requires it. Without a real one, attribution breaks and the user loses cashback.

## Detection methods

| Method | Trigger |
| --- | --- |
| Android background monitor | `GototrackMonitorService` via UsageStats |
| Agent match | `merchantHint`, `url`, or `packageName` from chat context |
| Manual | User picks the brand themselves |

## Activation sources

`gototrack_background_prompt` (the notification path) and `gototrack_agent`
(the MCP / chat path).

## Related

[activation](./activation.md), [platform-support](./platform-support.md)
