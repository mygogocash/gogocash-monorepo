/**
 * The inline blocks of the customer web document, byte for byte (#4020).
 *
 * Two documents carry them: public/index.html, the single-page shell that
 * today's web export ships, and app/+html.tsx, the root document of the
 * static export (EXPO_WEB_OUTPUT=static). nginx.conf.template pins each inline
 * script by a sha256 of its exact text, so one changed byte (a space, the
 * indent, a newline) makes the browser block it. web-csp.test.ts fails when
 * public/index.html and this module disagree, or when a script here has no pin.
 *
 * String.raw keeps the backslashes in the LINE script's regex as written.
 * Edit public/index.html and this module together, then update the pin in
 * nginx.conf.template; the test names the hash it expects.
 */

/** The JSON-LD block: organisation, website and app for search engines. */
export const JSON_LD_SCRIPT = String.raw`
      {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Organization",
            "@id": "https://gogocash.co/#organization",
            "name": "GoGoCash",
            "url": "https://gogocash.co/",
            "logo": "https://gogocash.co/android-chrome-512x512.png",
            "email": "info@gogocash.co",
            "sameAs": ["https://docs.gogocash.co/"]
          },
          {
            "@type": "WebSite",
            "@id": "https://gogocash.co/#website",
            "url": "https://gogocash.co/",
            "name": "GoGoCash",
            "description": "Cashback on shopping at Shopee, Lazada, Agoda and more. Save and earn rewards in Thailand and SEA.",
            "inLanguage": ["th", "en"],
            "publisher": { "@id": "https://gogocash.co/#organization" }
          },
          {
            "@type": "SoftwareApplication",
            "name": "GoGoCash",
            "applicationCategory": "FinanceApplication",
            "operatingSystem": "Web, iOS, Android",
            "url": "https://gogocash.co/",
            "description": "Cashback platform for online shopping in Thailand and Southeast Asia.",
            "offers": {
              "@type": "Offer",
              "price": "0",
              "priceCurrency": "THB"
            }
          }
        ]
      }
    `;

/**
 * Runs before the app loads: keeps a LINE (LIFF or OAuth) return URL before the
 * router can strip its query, and moves an endpoint return onto
 * /auth/line-callback. Its markers must match LINE_AUTH_RETURN_QUERY_KEYS in
 * src/auth/lineLogin.ts (pinned by line-login.test.ts).
 */
export const LINE_AUTH_RETURN_SCRIPT = String.raw`
      (function () {
        try {
          var href = location.href;
          if (
            !/[?&#](code|liffClientId|liffRedirectUri|liff\.state|error|error_description)=/.test(
              href
            )
          ) {
            return;
          }
          sessionStorage.setItem("gogocash.line.auth.returnHref.v1", href);
          var path = location.pathname.replace(/\/+$/, "") || "/";
          if (path === "/auth/line-callback") {
            return;
          }
          var next = new URL("/auth/line-callback", location.origin);
          var current = new URL(href);
          current.searchParams.forEach(function (value, key) {
            next.searchParams.set(key, value);
          });
          next.hash = current.hash;
          if (!next.searchParams.get("callbackUrl")) {
            next.searchParams.set("callbackUrl", "/profile");
          }
          location.replace(next.pathname + next.search + next.hash);
        } catch (e) {}
      })();
    `;

/**
 * The react-native-web root reset plus the image download deterrent CSS.
 * style-src allows inline styles, so it carries no pin; it stays identical so
 * both documents lay out the same.
 */
export const EXPO_RESET_STYLE = String.raw`
      html,
      body {
        height: 100%;
      }

      html {
        color-scheme: light dark;
      }

      body {
        overflow: hidden;
        font-family: "DM Sans", Anuphan, system-ui, sans-serif;
      }

      button,
      input,
      textarea,
      select {
        font: inherit;
      }

      a {
        color: inherit;
        text-decoration: none;
      }

      /* Image download deterrent (founder request 2026-07-22): block drag-to-save and the
         long-press callout on every image app-wide. This is a DETERRENT only — screenshots
         and the network tab still expose the raw asset; real protection needs CDN hotlink
         protection / signed URLs on media.gogocash.co. */
      img,
      [data-expoimage],
      [data-expoimage] * {
        -webkit-user-drag: none;
        -webkit-touch-callout: none;
        -webkit-user-select: none;
        user-select: none;
      }

      #root {
        display: flex;
        height: 100%;
        flex: 1;
      }
    `;
