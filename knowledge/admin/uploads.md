---
type: Policy
title: Admin uploads
description: Multipart FormData needs the default JSON content-type stripped.
tags: [audience:internal, admin]
timestamp: 2026-07-26T00:00:00Z
---

# Admin uploads

For multipart `FormData` uploads, **strip the default JSON `Content-Type`**.
Otherwise axios keeps `application/json`, the browser never sets the multipart
boundary, and the server receives an unparseable body.

Use the existing helper — do not hand-roll this:

```
apps/admin/src/lib/multipartFormHeaders.ts
```

It duck-types rather than importing `AxiosHeaders`: it calls `setContentType`
as an instance method when the headers object provides one, and falls back to
`.delete()` or a plain property delete when it does not. That fallback exists
because the headers object is not always a real `AxiosHeaders` instance — so
reaching for a static `AxiosHeaders.setContentType()` will not work here.

## Where uploads land

Media storage, the GCS fallback, and the credentials each environment needs are
in [media-storage](../content/media-storage.md).
