# The Railway drift check compares each deployment with the file that service deploys from

- Lesson: `scripts/railway-config-drift.mjs` reads each service's latest deployment (`latestDeployment.meta.serviceManifest`), never the service settings, and a service built from the repository deploys with its config file's values. So a preview service is compared with its `apps/*/railway.preview.json`, and the image-sourced `gogocash-app-preview` with its pinned GHCR digest: an image deploy applies no config file, so its build fields say nothing about drift.
- Why: compared with `railway.json`, every scheduled preview run from 18 Nov was red on the sleep that `railway.preview.json` turns on (#1979), so a real drift could hide in a check that was always red. Reading the settings instead misleads too: admin's settings say RAILPACK, but its deployments run the file's DOCKERFILE.
- Source: #7033 (CI work queue item 7; scheduled drift run jl9ww9p9gv, 25 Nov 2026)
