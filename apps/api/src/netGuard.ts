import dns from 'node:dns/promises';
import net from 'node:net';

/**
 * Server-side fetches of user-supplied URLs (cloud connectors) must not reach the server's own network:
 * cloud metadata endpoints (169.254.169.254), localhost admin ports, or private RFC 1918 services.
 * Set ALLOW_PRIVATE_NETWORK_FETCH=true to allow private addresses (e.g. an on-prem file server on a LAN).
 */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === '::' || v === '::1') return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v);
  }
  return true;
}

export async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Enter a valid http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) URLs can be fetched.');
  if (url.username || url.password) throw new Error('Put credentials in the auth header, not in the URL.');
  if (process.env.ALLOW_PRIVATE_NETWORK_FETCH === 'true') return url;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true, verbatim: true });
  if (addrs.length === 0 || addrs.some((a) => isPrivateAddress(a.address))) {
    throw new Error(`Refusing to fetch ${url.hostname}: it resolves to a private or local network address.`);
  }
  return url;
}

/** fetch() that re-validates every redirect hop against the private-network rule. */
export async function safeFetch(rawUrl: string, init: RequestInit & { maxRedirects?: number } = {}): Promise<Response> {
  let current = rawUrl;
  const max = init.maxRedirects ?? 5;
  for (let hop = 0; hop <= max; hop++) {
    await assertPublicHttpUrl(current);
    const resp = await fetch(current, { ...init, redirect: 'manual' });
    if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
      current = new URL(resp.headers.get('location')!, current).toString();
      continue;
    }
    return resp;
  }
  throw new Error('Too many redirects.');
}
