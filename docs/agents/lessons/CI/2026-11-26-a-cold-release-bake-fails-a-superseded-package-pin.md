# A cold release bake fails a superseded package pin at once

- Lesson: Making a release bake cold turns every superseded exact `apk` pin into a failed release build on the next run. A bake that still reads the cache stays green. When a bake goes `no-cache`, list the Dockerfiles' exact package pins and say where the first cold failure would show.
- Why: #7031's review found exact pins in the API Dockerfile that a warm bake never re-resolved.
- Source: #7031 (`notes/reviews/7031-b596eb2.md`)
