import { createRequire } from "node:module";

/**
 * The inline script that ends every page of a static web export, as the
 * installed toolchain writes it (#4020). `expo export` runs @expo/cli, whose
 * @expo/router-server renders each page with React's renderToReadableStream
 * and passes this text as bootstrapScriptContent, so the page ends with
 * `<script id="_R_">globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>`. That
 * flag makes the client hydrate the server HTML instead of rendering over it.
 * (A page with loader data gets the data in the same script; no route has a
 * loader yet.)
 *
 * Read from the installed package, not copied, so a toolchain bump that
 * changes the script fails the tests that pin it (web-csp.test.ts,
 * web-static-output.test.ts) instead of the browser blocking it.
 */
export function installedExpoBootstrapScript(): string {
  const fromApp = createRequire(import.meta.url);
  const fromExpo = createRequire(fromApp.resolve("expo/package.json"));
  const fromCli = createRequire(fromExpo.resolve("@expo/cli/package.json"));
  const react = fromCli("@expo/router-server/build/utils/react.js") as {
    getBootstrapContents: (options: { hydrate?: boolean }) => string;
  };
  return react.getBootstrapContents({ hydrate: true });
}
