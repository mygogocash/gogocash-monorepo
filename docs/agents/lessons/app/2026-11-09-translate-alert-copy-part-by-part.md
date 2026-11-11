# Translate a native alert's sentence part by part, never as one joined string

- Lesson: When a system alert builds one sentence from several catalog entries (the copy, a policy name, the closing full stop), translate each piece with `tc()` and join the translated pieces. Do not join the English first.
- Why: `tc()` looks up the whole English string, so a joined sentence matches no catalog entry and renders in English. The Thai and Vietnamese members see English with no error, because the fallback is silent. The web banner never hit this, because it renders each piece as its own text node around the link.
- Source: #5116 follow-up, the phone consent alert (9 Nov 2026); `apps/app/src/pdpa/nativeConsentAlert.ts`
