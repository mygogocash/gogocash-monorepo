# A pull request's Trivy job reads main's cached advisory database, so main can go red while pull requests stay green

- Lesson: a pull request's Trivy job restores main's last green `trivy-db-main-0.72.0-<day>` cache, so when Trivy's DB gains an advisory, main's own DevSecOps turns red while pull request runs stay green until their cached DB expires. Before merging, read main's own `DevSecOps / trivy · filesystem` result, not only the pull request's.
- Why: on 4 Dec 2026 main went red at 08:31 ICT on dompurify and mongoose advisories, while the train's PR heads (#7381, #7386) still passed Trivy at 08:31 to 08:40 ICT, so merges kept landing on a red main.
- Source: this PR
