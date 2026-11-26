# A job that holds a release credential reads no shared cache

- Lesson: Judge a build job's cache exposure by the credentials the job holds, not by who gets its binary. A job with `EXPO_TOKEN`, or any release or deploy token, reads no cache a pull-request job can write: no sccache, no Gradle remote cache, no EAS cache.
- Why: native-android's `preview` profile ships only to internal testers, but its build step holds `EXPO_TOKEN`, and a planted Gradle build-logic entry from Depot Cache would run in its Gradle daemon (#7026 review O4). Every Depot CI job, pull requests included, can write Depot Cache.
- Source: #7026 review O4 (25 Nov 2026)
