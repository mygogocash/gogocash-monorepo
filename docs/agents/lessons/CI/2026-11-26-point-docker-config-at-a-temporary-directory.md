# Point DOCKER_CONFIG at a temporary directory

- Lesson: `docker login --password-stdin` keeps the credential off the process arguments. With no credential helper, Docker still writes it, base64-encoded, to the Docker config file until `docker logout`. A rule that it never lands in a file has to set `DOCKER_CONFIG` to a new temporary directory and remove that directory when the step ends.
- Why: #7033's review found a never-in-a-file claim that `--password-stdin` does not meet on its own.
- Source: #7033 (`notes/reviews/7033-f591a66.md`)
