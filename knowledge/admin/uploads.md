---
type: Policy
title: Admin uploads
description: Multipart FormData needs the default JSON content-type stripped.
tags: [audience:internal, admin]
timestamp: 2026-07-26T00:00:00Z
---

# Admin uploads

For multipart `FormData` uploads, **strip the default JSON `Content-Type`**:

```ts
AxiosHeaders.setContentType(false);
```

Otherwise axios keeps `application/json` and the browser never sets the
multipart boundary, so the server receives an unparseable body.

## Where uploads land

Media storage, the GCS fallback, and the credentials each environment needs are
in [media-storage](../content/media-storage.md).
