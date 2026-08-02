---
type: Policy
title: Quest media
description: Quest hero and how-to art follows admin uploads, never bundled PNGs.
tags: [audience:internal, rewards, content]
timestamp: 2026-07-26T00:00:00Z
---

# Quest media

Quest hero and how-to media must follow **admin uploads**, served from:

```
GET /point/get-quest-open
```

**Not hardcoded bundled PNGs.** Bundling the art means an operator changing a
quest image ships nothing until the next native build — and on native, a bundled
asset cannot be replaced over the air at all. See
[ota-vs-native](../delivery/ota-vs-native.md).

## Related

[media-storage](../content/media-storage.md) — where uploaded quest art is stored.
