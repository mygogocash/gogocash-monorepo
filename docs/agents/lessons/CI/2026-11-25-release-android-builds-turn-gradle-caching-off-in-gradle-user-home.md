# Release Android builds turn the Gradle build cache off in GRADLE_USER_HOME

- Lesson: To keep a release `eas build --local` off Depot Cache, write `org.gradle.caching=false` into `~/.gradle/gradle.properties` before the build. A blank `DEPOT_TOKEN` is not enough. To switch the EAS cache off from a workflow, set `EAS_RESTORE_CACHE` and `EAS_SAVE_CACHE` to `0`. A workflow `EAS_USE_CACHE` or `EAS_GRADLE_CACHE` loses to the value in eas.json.
- Why: Depot writes `~/.gradle/init.gradle` with its own cache token. That file points Gradle at Depot Cache whenever `org.gradle.caching=true`, and withDepotBuildCache always sets that in the project's gradle.properties. Gradle ranks GRADLE_USER_HOME's file above the project's, and EAS runs `gradlew` with no `--build-cache`. In eas-cli 21.2.0, build-tools spreads the job env (eas.json) over the process env (`context.ts`), and a local build skips the EAS cache restore and save (`builders/android.ts`).
- Source: #7011 item 4 (25 Nov 2026)
