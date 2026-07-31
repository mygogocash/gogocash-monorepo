# #1247 — preview digest cutover (CSP #1276)

| Field | Value |
| --- | --- |
| Source SHA | `cb166a66ff17e7ee91218771fd68c8076ee63a00` |
| Depot Images | SUCCESS (`q606snmxvn` / run `ps_qdhc16rdnv`) |
| New digest | `sha256:4d491bccc33e8c93b9ae799f39bd645362eff2849726252d02e92b0e47d1702c` |
| Previous Railway pin | `sha256:4ed27276f471308c2aafea60faa885843f0fb757292fa73665c2a3d98a03d404` |
| Railway service | `gogocash-app-preview` |
| Deploy | `67ff1cc6-cef2-4d90-84fa-aa21237a4fb4` SUCCESS |

Pin method: GraphQL `serviceInstanceUpdate` with `environmentId` + `source.image`
(CLI `service source connect` did **not** stick on this lane). Redeploy via
`serviceInstanceDeployV2`.

## Verification

| Probe | Result |
| --- | --- |
| Preview Report-Only includes GTG hashes + Insights origins | OK |
| `railway:lane-check:preview` with authorized digest | PASS (`registryCredentials=present`) |
| `https://preview.gogocash.co/env-manifest.json` | `commit=cb166a66ff17` |
| Pre-deploy verify dispatch `zw8w5vgwx6` | App manifest step passed; job then waited on API `deployment-proof` (still `7d4a981c…`, GitHub lane, not part of this app digest cutover). Cancelled after app proof. |

Rollback: re-pin to `sha256:4ed27276f471308c2aafea60faa885843f0fb757292fa73665c2a3d98a03d404` and
`serviceInstanceDeployV2`.

## Remaining for #1247 close

1. Full browser/device matrix (Safari/Firefox + LIFF/Telegram/MiniPay/OTP)
2. Enforcement canary PR + rollback proof
