# Print new Model({}).toObject() to see what a Mongoose schema really stores

- Lesson: To see a Mongoose schema's real stored defaults, run `node -r apps/api/scripts/register-swc-runtime.cjs` and print `new Model({}).toObject()`: array paths get an implicit `[]` even without a `default`. `ts.transpileModule` cannot do this on TypeScript 7.0.2, which exports no `ModuleKind`.
- Why: The #7216 review met `attachments: []`, an implicit array default that the schema file does not state.
- Source: #7216 (`notes/reviews/7216-5703b4b.md`)
