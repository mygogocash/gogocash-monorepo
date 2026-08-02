# preview app-web GHCR registry credentials (2026-07-29)

## Symptom

Railway Notifications: 3 open **Build Failed** alerts —
`gogocash-app-preview deployment failed` (GoGoCash | preview).

## Root cause

`CREATE_CONTAINER` failed with:

> We were unable to connect to the registry for this image. If you are using a
> private image, please make sure your credentials are valid.

Failed deployment IDs (value-free):

| deploymentId | createdAt (UTC) | image digest prefix | registryCredentials on meta |
| --- | --- | --- | --- |
| `2837977d-7408-4e3b-9d11-0a04102ab219` | 12:43:11 | `ad53c9ff…` | absent |
| `3b937644-7dda-4a58-bd47-eae2559f21fa` | 12:44:04 | `ad53c9ff…` | absent |
| `3e5113a3-2cce-498f-8388-96aa92e74cdb` | 12:45:43 | `adfd256b…` | absent |

## Recovery

Credentials restored on the service; redeploy succeeded:

| deploymentId | createdAt (UTC) | status | registryCredentials |
| --- | --- | --- | --- |
| `7ea7b266-a8e9-4463-a48a-cc6f58b9d102` | 13:38:07 | SUCCESS | present |

Host `https://preview.gogocash.co` returned HTTP 200 after recovery.

## Guard

`scripts/railway-lane-check.mjs` now fails closed when an image-lane service's
`latestDeployment.meta` lacks private registry credentials (presence-only;
credential material never printed).
