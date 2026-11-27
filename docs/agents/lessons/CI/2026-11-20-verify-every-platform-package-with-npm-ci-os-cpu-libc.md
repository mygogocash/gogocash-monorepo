# Verify every platform package of a binary tool with npm ci --os --cpu --libc

- Lesson: To check the registry signature and provenance of every platform package a lockfile records, not only this machine's, copy the folder's `package.json`, lockfile and `.npmrc` into one scratch folder per platform, run `npx -y npm@12.0.1 ci --os=<os> --cpu=<cpu> [--libc=glibc|musl] --ignore-scripts` there, then `npx -y npm@12.0.1 audit signatures --include-attestations`.
- Why: On the Mac Studio `npm ci` installs only the darwin-arm64 package, so `audit signatures` vouched for 2 of Squawk's 8 packages; the scratch installs, one platform package each with glibc and musl told apart, verified all 8, and `npm view <package>@<version> dist.integrity dist.tarball` matched every lockfile entry.
- Source: #6408 (Part 4)
