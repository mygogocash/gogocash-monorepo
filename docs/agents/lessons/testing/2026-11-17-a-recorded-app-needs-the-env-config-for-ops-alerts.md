# A recorded app needs the env config namespace for ops alerts

- Lesson: A recorded spec for a module that dispatches ops alerts must add `ConfigModule.forRoot({ load: [envConfig], ignoreEnvFile: true })` to the app and replace `EmailService` with a stand-in that records its calls. A log line `OPS_ALERT_EMAIL is not a usable address; skipping ops alert ...` in a first recording is the cue that it is missing.
- Why: `OpsAlertService` reads its mailbox from `config.get('env.OPS_ALERT_EMAIL')`. Only the AppModule loads that namespace, so a bare module graph skips every alert even with the environment variable set, and the recording never shows the ledger rows or the email production sends. In #6465 Part 1 the first run of the cut-short feed step showed exactly that line.
- Source: #6465 (Part 1, `apps/api/src/involve/involve-admin.recorded.mongo.spec.ts`)
