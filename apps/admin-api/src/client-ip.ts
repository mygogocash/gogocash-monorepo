// The gateway's client-IP rule (infra/cloudflare/gateway/gateway.mjs isClientIp),
// so the admin-api refuses exactly the calls the gateway's AdminUpstream refuses.
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6_CHARACTERS = /^[0-9a-f:.]+$/i;

/** A literal IPv4 or IPv6 address, as Cloudflare puts in cf-connecting-ip. */
export function isClientIp(value: unknown): boolean {
  if (typeof value !== "string") return false;
  if (IPV4.test(value)) return true;
  if (!value.includes(":") || !IPV6_CHARACTERS.test(value)) return false;
  try {
    return new URL(`http://[${value}]/`).hostname !== "[::]";
  } catch {
    return false;
  }
}
