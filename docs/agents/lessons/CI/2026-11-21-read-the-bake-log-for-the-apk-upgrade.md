# Read the bake log for the apk upgrade line

- Lesson: "Docker cache (Depot) / Bake Railway images on Depot" is a real linux/amd64 build of `apps/app/Dockerfile.web.depot` and runs on PRs that touch `Dockerfile.web.railway` or `.depot`. With no local Docker daemon, prove an apk floor from that job's log: take the job id from the check run's `details_url` (`?job=`), run `depot ci logs <job id> --org <org>`, and read "Upgrading <pkg> (old -> new)", not a CACHED step.
- Why: On #6855 the PR body said no local image build was possible while this check already covers the amd64 case, and a "not run, no daemon" note leaves the floor unproven until the next promote.
- Source: #6855 (bake log apk proof), 21 Nov 2026
