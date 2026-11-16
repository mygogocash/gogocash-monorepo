# An unset design mix is on, but preview native builds stay old

- Lesson: When a native build shows the old design, read EXPO_PUBLIC_DESIGN_MIX with `eas env:get`, not `eas env:list` piped to grep. The flag is inlined at build time. Unset or empty now turns every piece on, and only `none` is the old design. A fix needs a new native build.
- Why: The default flipped on 23 Oct (checked again on 11 Nov). Production web and the EAS production environment were set to `all`, including production-closed, production-push-internal and production-gogopass. EAS preview and development, and eas.json, were left unset, so preview and closed-test native builds still showed the old design. iOS 46 and 47 and Android 122 to 125 (all 1.0.11) shipped that way, with no OTA at that runtime, and an OTA would have left App Review on the old binary.
- Source: #6655 (this PR), coordinator's notes, 23 Oct
