# #1124 — L0-01 Firebase native file local helper

Date (UTC): 2026-07-29  
Branch: `cursor/store-release-l0-01-firebase-preflight-2f02`  
Owner: agent (validator only; EAS upload remains founder)

## What shipped

| Artifact | Path |
| --- | --- |
| Helper | `scripts/store-release-l0-01-firebase-files.mjs` |
| Tests | `scripts/store-release-l0-01-firebase-files.test.mjs` |
| npm | `store-release:l0-01-firebase-files`, `test:store-release-l0-01-firebase-files` |

## Receipts

```text
node --test scripts/store-release-l0-01-firebase-files.test.mjs
→ 5 passed

# Committed staging files must fail closed:
node scripts/store-release-l0-01-firebase-files.mjs \
  --android apps/app/google-services.json \
  --ios apps/app/GoogleService-Info.plist
→ exit 1
→ ANDROID/IOS project_id is gogocash-staging; must be gogocash-7518f
→ No secret values were printed.
```

## Founder next

1. Download production files from Firebase `gogocash-7518f`
2. Run helper on those local paths
3. `eas login` + run printed `eas env:create` lines
4. `eas build -p android --profile production-closed`
