# Decode an npm tool's SLSA attestation per platform

- Lesson: To review a binary npm tool, decode each package's SLSA attestation (`/-/npm/v1/attestations/<pkg>@<ver>`) to pin the repository, workflow, tag, and commit, and run `npm audit signatures` once per platform with `npm ci --os/--cpu/--libc`.
- Why: On #6845, audit signatures on one Mac covered 2 of Squawk's 8 packages and said only that some workflow signed them.
- Source: #6845 (Squawk attestations), 21 Nov 2026
