# EAS Build metadata upload 400 runbook

Use this runbook when `eas build` uploads the project archive successfully but
prints this warning:

```text
Failed to upload metadata to EAS Build

Reason: Request failed: 400 (Bad Request)
```

This warning is not, by itself, a failed build. It is also not enough evidence
to trust the build. Apply the receipt checks below before continuing a store
release or an OTA rollout.

## What the failed upload contains

EAS CLI creates two separate uploads during a cloud build request:

1. The required project archive contains the source used by the remote worker.
2. The optional project metadata file is JSON shaped like
   `{ "archiveContent": ["path/to/file", ...] }`.

The metadata file contains archive path names, not source contents, build
artifacts, fingerprints, runtime manifests, environment variables, or
telemetry. EAS introduced it so the build dashboard can display the contents of
an uploaded archive. See the upstream implementation and rationale in
[expo/eas-cli#2149](https://github.com/expo/eas-cli/pull/2149).

When this upload fails, EAS CLI catches the error, logs the warning, and sends
the build request without `metadataLocation`. The already-uploaded source
archive remains the build input. Therefore the immediate effect is loss of the
optional archive-content inventory in EAS, not corruption of the AAB, IPA, or
OTA runtime record.

## GoGoCash investigation receipt

Issue [#1794](https://github.com/mygogocash/gogocash-monorepo/issues/1794)
recorded the warning on three consecutive production invocations on 2026-08-13.
The two completed runtime `0.7.0` builds remained internally coherent:

| Platform | Build | EAS build ID | Result | Artifact | Fingerprint | Runtime / channel | Source commit |
| --- | ---: | --- | --- | --- | --- | --- | --- |
| Android | 72 | `600fb0e9-81c4-446b-8cc9-237f3ce72ba5` | `FINISHED` | present | `edeeaeb7357423fbf6aeb4727f23c6a3f264920e` | `0.7.0` / `production` | `0620343a4ef61bd410daf97efc0c1668c2ef788a` |
| iOS | 18 | `d9928e0b-fbee-409c-9e4c-72dea9953f7a` | `FINISHED` | present | `842a6ae92b990f7c01123b29f1b6a9d8077fbfd8` | `0.7.0` / `production` | `0620343a4ef61bd410daf97efc0c1668c2ef788a` |

The warning appeared before project fingerprint computation, which then
completed. EAS returned the fingerprints, artifacts, build metrics, runtime,
channel, and source commit in both final build records.

### What the evidence rules out

- The `591 MB` archive message does not prove that payload size caused the 400.
  A current `build:inspect` archive has 5,296 files, while its equivalent
  metadata JSON is only 280,877 bytes (`0.268 MiB`).
- The source tree at the affected commit has 5,271 tracked files; serializing
  those paths produces approximately 280,105 bytes (`0.267 MiB`). The exact
  historical upload archive is no longer available, so archive-size causation
  must remain unproven rather than inferred.
- EAS CLI `21.6.0` and `21.8.0` contain identical metadata creation and upload
  implementations. The terminal text “21.8.0 is now available” is an upgrade
  notice; it does not mean the process used 21.8.0, and upgrading alone is not a
  demonstrated fix.
- Expo reported no EAS Build incident for the affected window. The observed
  boundary is the optional signed metadata-storage request returning HTTP 400;
  Expo did not expose a more specific response body.

Do not add broad ignore rules, remove release evidence, disable fingerprints,
or loosen OTA audience checks to silence this warning. Those changes would not
address the evidenced failure boundary.

## Acceptance procedure

Capture the EAS build ID printed by the build command, then run the following
from `apps/app`. Set the expected runtime and exact Git commit deliberately; do
not derive either from the returned build record.

```bash
BUILD_ID='<eas-build-id>'
EXPECTED_RUNTIME='<app-runtime-version>'
EXPECTED_SHA='<40-character-source-commit>'
RECEIPT="$(mktemp)"

eas build:view "$BUILD_ID" --json > "$RECEIPT"

jq -e \
  --arg runtime "$EXPECTED_RUNTIME" \
  --arg sha "$EXPECTED_SHA" \
  '
    .status == "FINISHED" and
    ((.artifacts.applicationArchiveUrl // .artifacts.buildUrl // "") != "") and
    ((.fingerprint.hash // "") != "") and
    .runtimeVersion == $runtime and
    .channel == "production" and
    .gitCommitHash == $sha
  ' "$RECEIPT"
```

The command must exit zero. Record the build ID, platform, build number,
fingerprint hash, runtime, channel, and source SHA in the release issue. Never
paste signed artifact or log URLs into GitHub, Linear, chat, or documentation.

For a production OTA, this receipt does not replace
`scripts/check-ota-runtime-has-build.mjs`; the normal runtime-audience guard must
still pass for every required platform.

## Decision table

| Evidence | Decision |
| --- | --- |
| Metadata warning only; receipt check passes | Accept the cloud build and continue the release workflow. Note that archive-content inspection may be unavailable. |
| Build is not `FINISHED` | Stop. Diagnose the actual remote build failure. |
| Artifact or fingerprint is missing | Stop. Do not submit or target the build with an OTA. |
| Runtime, channel, or source SHA differs | Stop. Treat it as the wrong release artifact. |
| Required archive-content inspection is unavailable | Retry later or report the signed metadata upload failure to Expo with the build ID and CLI version. Do not rebuild merely to hide the warning. |
| The warning changes to a project-archive upload failure | Stop. The required source upload failed; this runbook no longer applies. |

## Escalation packet

If the warning continues and archive inspection is operationally required,
provide Expo Support with:

- EAS build ID and timestamp
- platform and build profile
- `eas --version` output, distinguishing installed from available version
- the exact HTTP status and request ID, if one is printed
- `eas build:inspect --platform <android|ios> --stage archive --profile production --output <temporary-directory>` file count and total size

Do not include EAS tokens, signed URLs, environment values, store credentials,
or the generated source archive.
