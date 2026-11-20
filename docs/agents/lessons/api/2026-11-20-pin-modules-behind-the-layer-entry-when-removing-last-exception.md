# Pin a module's MODULES_BEHIND_THE_LAYER entry when removing its last named exceptions

- Lesson: When a Part removes a module's last named exceptions from `MODULES_BEHIND_THE_LAYER`, add a test that pins the module's entry in that list.
- Why: On #6820, removing all 20 PDPA gather exceptions left nothing failing the lint if `'pdpa'` were dropped from `MODULES_BEHIND_THE_LAYER`.
- Source: #6820 (6820-292d307)
