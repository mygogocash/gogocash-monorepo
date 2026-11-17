# Compile a generated TypeScript client in the image build, with extensionless imports

- Lesson: To load a generated TypeScript client (the Prisma client) from a Node image, generate and compile it in the build stage with swc next to its `.ts` (`npm run prisma:compile`), load the `.js` from built code and the `.ts` under Jest, and set the generator's `importFileExtension = ""` so one set of files serves both.
- Why: Node refuses to load a `.ts` file under node_modules (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), the `prisma-client` generator copies tsconfig's `allowImportingTsExtensions` into `./enums.ts` specifiers, and swc keeps specifiers as written, so a compiled client built without that option still requires the `.ts` files (proved: the image failed on `internal/class.ts`). Main's image generated no client at all, so `DATA_STORE=postgres` exited 1 with `the Postgres client did not load`.
- Source: #6408 (PR B)
