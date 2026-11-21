# A Dockerfile copy guard covers re-include, ARG, and escape

- Lesson: A Dockerfile copy guard that pins the root `.dockerignore` also refuses a later `!` line that re-includes node_modules, a COPY source built from an ARG, and a `# escape=` parser directive (or it honours that directive when joining lines). It also checks a `<Dockerfile>.dockerignore` beside each root-context Dockerfile, which Docker uses instead of the root ignore file.
- Why: On #6845, `ARG SRC=.` plus `COPY ${SRC} ./` and `!tools/squawk/node_modules` passed the hygiene test, and a backtick-continued `COPY . ./` plus a Dockerfile-specific ignore without node_modules passed 67 of 67.
- Source: #6845 (Dockerfile copy guard), 21 Nov 2026
