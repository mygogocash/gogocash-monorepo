/* GoGoCash web push service worker.
 *
 * Served from the export root at /sw.js so its scope covers the whole origin —
 * a worker served from a subdirectory can only receive pushes for that
 * subdirectory, which would silently drop every notification.
 *
 * `public/` is copied verbatim into the Expo web export, so this file ships as
 * written: no bundler, no transpile, no imports. Keep it plain ES2019 that every
 * browser with a PushManager can parse, and keep it standalone — a syntax error
 * or a bare import here means the worker never installs and web push is dead
 * with no visible failure in the app.
 *
 * nginx serves it with `Cache-Control: no-cache` (see nginx.conf.template).
 * A cached service worker is a stuck service worker: browsers check for an
 * update on navigation, and a stale copy would keep handling pushes with old
 * logic long after a deploy.
 */

/* global self */

// Take over from a previous worker immediately rather than waiting for every
// tab to close. A half-updated pair of workers handling pushes differently is
// worse than a brief takeover.
self.addEventListener("install", function () {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

/**
 * Only in-app relative paths are ever opened.
 *
 * An absolute URL from a notification payload is an open redirect out of the
 * app: anything that can enqueue a push could send a member to a phishing page
 * wearing our notification chrome. A value that is not a single-slash-prefixed
 * relative path falls back to the home route.
 */
function safeInAppPath(value) {
  if (typeof value !== "string") return "/";
  var path = value.trim();
  if (path.charAt(0) !== "/") return "/";
  // "//host" is protocol-relative and leaves the origin.
  if (path.charAt(1) === "/") return "/";
  if (path.indexOf("\\") !== -1) return "/";
  return path;
}

self.addEventListener("push", function (event) {
  var payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch (error) {
      payload = {};
    }
  }

  var title = typeof payload.title === "string" ? payload.title : "GoGoCash";
  var body = typeof payload.body === "string" ? payload.body : "";
  var path = safeInAppPath(payload.path);

  event.waitUntil(
    self.registration.showNotification(title, {
      body: body,
      icon: "/android-chrome-192x192.png",
      badge: "/favicon-32x32.png",
      data: { path: path, extra: payload.data || {} },
      // Collapse repeats of the same notification instead of stacking them: a
      // retried delivery must not read as two separate events to the member.
      tag: payload.tag,
      renotify: false,
    }),
  );
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var target = safeInAppPath(
    event.notification.data && event.notification.data.path,
  );

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(function (windowClients) {
        // Focus an existing tab rather than opening a duplicate one. Members
        // keep the app open; a second tab loses their place.
        for (var index = 0; index < windowClients.length; index += 1) {
          var client = windowClients[index];
          if (client.url.indexOf(self.registration.scope) === 0) {
            if (typeof client.navigate === "function") {
              return client.navigate(target).then(function (navigated) {
                return (navigated || client).focus();
              });
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(target);
      }),
  );
});

// A browser can expire a subscription and mint a new one. Nothing can be sent
// to the old endpoint after that, so the app has to re-register — the worker
// cannot do it itself because it holds no session token. Telling every open tab
// is the only thing available here.
self.addEventListener("pushsubscriptionchange", function (event) {
  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(function (windowClients) {
        for (var index = 0; index < windowClients.length; index += 1) {
          windowClients[index].postMessage({
            type: "gogocash:push-subscription-change",
          });
        }
      }),
  );
});
