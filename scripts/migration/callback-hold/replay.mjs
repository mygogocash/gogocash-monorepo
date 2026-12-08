import { decryptHeldPayload } from './crypto.mjs';

const textDecoder = new TextDecoder();

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function replayHeldCallbacks({
  store,
  key,
  targetOrigin,
  fetchImpl = globalThis.fetch,
}) {
  if (!targetOrigin) {
    throw new Error('targetOrigin is required for callback replay');
  }
  const entries = (await store.list()).sort((a, b) => a.value.seq - b.value.seq);
  let replayed = 0;

  for (let i = 0; i < entries.length; i += 1) {
    const { key: storeKey, value: record } = entries[i];
    const plaintext = await decryptHeldPayload({ key, record });
    const payload = JSON.parse(textDecoder.decode(plaintext));

    const base = new URL(targetOrigin);
    if (
      typeof payload.path !== 'string' ||
      payload.path.startsWith('//') ||
      payload.path.startsWith('/\\')
    ) {
      throw new Error(`Refusing non-relative replay path for seq ${record.seq}`);
    }
    const resolved = new URL(payload.path, base);
    if (resolved.origin !== base.origin) {
      throw new Error(`Refusing off-origin replay target for seq ${record.seq}`);
    }
    const targetUrl = resolved.toString();
    const headers = new Headers(payload.headers || {});
    headers.set('x-gogocash-replay-id', `hold-${record.seq}-${payload.idempotencyKey}`);

    const hasBody = payload.method !== 'GET' && payload.method !== 'HEAD';
    const body = hasBody && payload.bodyBase64 ? base64ToBytes(payload.bodyBase64) : undefined;

    const response = await fetchImpl(targetUrl, {
      method: payload.method,
      headers,
      body,
    });

    if (response.status >= 200 && response.status < 300) {
      await store.delete(storeKey);
      replayed += 1;
      continue;
    }

    return {
      replayed,
      haltedAtSeq: record.seq,
      status: response.status,
      remaining: entries.length - replayed,
    };
  }

  return {
    replayed,
    haltedAtSeq: null,
    status: 200,
    remaining: 0,
  };
}
