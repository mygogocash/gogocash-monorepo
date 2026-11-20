# Check Alpine's APKINDEX on both architectures before adding an apk floor

- Lesson: When the app-web candidate scan fails closed on a package that `nginx:alpine` ships, first read `https://dl-cdn.alpinelinux.org/alpine/v3.24/main/{x86_64,aarch64}/APKINDEX.tar.gz` for the fixed version. Then add a quoted floor (`"pkg>=x.y.z-rN"`) to the runtime stage's existing `apk add --no-cache --upgrade` line in all three app-web Dockerfiles (`Dockerfile.web`, `.web.depot`, `.web.railway`), with a `scripts/ci-workflows.test.mjs` test that fails without the floor or its quotes.
- Why: Trivy's "Fixed Version" says what Alpine will ship, not what the mirror serves on both architectures today. A floor the repository cannot satisfy fails every image build instead of only the scan. For CVE-2026-86144 both indexes already carried `libxml2 2.13.9-r3`, so the floor was safe.
- Source: #6854 (the Images gate failure on the 03:17 ICT preview promote of 87d266477e), 21 Nov 2026
