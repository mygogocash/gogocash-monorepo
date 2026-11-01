# API health (curl)

Liveness and readiness prove the local API process is worth driving before UI
work. This is not a substitute for an admin user journey.

## Sub-features

- `api-live` — `GET /health` returns `{ "status": "ok" }`.
- `api-ready` — `GET /health/ready` reports Mongo up (preferred before writes).

## How to get to it (user POV)

- Operators do not hit these; agents do, as a preflight.

## Driving it with curl

Preconditions:

- API process listening on `:8080`.

```bash
curl -fsS http://127.0.0.1:8080/health
curl -fsS http://127.0.0.1:8080/health/ready
```

- **Proof.** Save stdout under `.verify-evidence/<branch>/logs/api-health.txt`.
  Doctor already covers the live check; keep ready in the log when Mongo matters.

## Gotchas

- `/health` can be ok while Mongo is down — use `/health/ready` before mutations.
- Local API may 503 on `/health` if admin forwarder secret validation fails in
  some env shapes; fix Launch env rather than skipping doctor.
