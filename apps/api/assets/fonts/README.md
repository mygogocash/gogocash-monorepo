# Share card fonts

Anuphan Regular and Bold, copied unmodified from `@expo-google-fonts/anuphan`
0.4.1, the same family the customer app uses. Licensed under the SIL Open Font
License 1.1 (`OFL.txt`).

`src/share/share-og-font.ts` points fontconfig at this folder so the Open
Graph images rendered by `src/share` can draw Thai. The API's runtime image
(`node:alpine`) ships no fonts at all: without these files every glyph renders
as an empty box. The runtime stage of `apps/api/Dockerfile` copies this folder.
