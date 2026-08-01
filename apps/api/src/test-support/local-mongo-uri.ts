const LOCAL_MONGO_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Opt-in integration specs may use only an explicit loopback Mongo URI.
 * Invalid, absent, or hosted values disable the optional suite instead of
 * being parsed later from inside a skipped describe callback.
 */
export function optionalLocalMongoUri(value: string | undefined) {
  // Unset is the normal case (CI has no Mongo by design — see the lean-CI note
  // in .depot/workflows/ci.yml), so it stays silent.
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'mongodb:' || !LOCAL_MONGO_HOSTS.has(url.hostname)) {
      warnRejectedMongoUri(url.hostname || value.trim());
      return undefined;
    }
    return url.toString();
  } catch {
    warnRejectedMongoUri('<unparseable>');
    return undefined;
  }
}

/**
 * A PROVIDED-but-rejected URI is the confusing case and the only one worth a
 * warning: the operator believes they enabled the integration suite, the suite
 * `describe.skip`s anyway, and the run is green with zero signal that anything
 * was skipped. Unset stays quiet — that is the expected CI state, not a mistake.
 *
 * Never echoes the URI: it may carry credentials. Only the hostname, which is
 * the part that decided the rejection.
 */
const warnedHosts = new Set<string>();

function warnRejectedMongoUri(host: string): void {
  if (warnedHosts.has(host)) return;
  warnedHosts.add(host);
  console.warn(
    `[local-mongo-uri] ignoring Mongo URI for host "${host}": opt-in integration ` +
      'suites accept a loopback mongodb:// URI only, so the suite stays SKIPPED. ' +
      'Point it at localhost/127.0.0.1 to actually run it.',
  );
}

export function localMongoDatabaseUri(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}
