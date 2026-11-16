# An OTA reads only the EAS environment, never the eas.json build env

- Lesson: `eas update --environment production` inlines only the EAS environment; the `env` block of an `eas.json` build profile reaches store builds only. Sixteen public values lived only in `eas.json`, so the first 1.0.13 update showed Involve Xtra shops (only the literal "0" hides them) and turned iOS rewarded ads off (no unit). Keep every `EXPO_PUBLIC_*` value of `build.production.env` in the EAS production environment with the same value; the OTA preflight now refuses a publish that misses one. After publishing, `eas fingerprint:compare --build-id <store build> --environment production` should differ only in checkout paths.
- Why: the binary and its updates read different env sources, and a flag that defaults on when unset (`!== "0"`) flips without any error.
- Source: #6305, 1.0.13 OTA incident, 13 Nov 2026 (bad update 9b28c88e rolled back, fixed update fb58bab3; 1.0.12 republished as 847a9a49)
