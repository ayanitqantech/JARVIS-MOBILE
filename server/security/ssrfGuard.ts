import dns from "node:dns/promises";
import net from "node:net";
import { ServerGeminiError } from "../gemini/geminiClient";

export interface ResolvedAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<ResolvedAddress[]>;

let customDnsLookup: DnsLookupFn | null = null;

export function setDnsLookupForTests(fn: DnsLookupFn | null): void {
  customDnsLookup = fn;
}

export function hasCustomDnsLookupForTests(): boolean {
  return customDnsLookup !== null;
}

const DISALLOWED_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /\.localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /\.localdomain$/i,
  /\.home\.arpa$/i,
];

const DISALLOWED_METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata",
  "instance-data",
]);

function parseIpv4Octets(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function isDisallowedIpv4Octets(o: number[]): boolean {
  const [a, b, c] = o;
  // 0.0.0.0/8 (unspecified / "this host on this network")
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (CGNAT / RFC6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 (IETF protocol assignments)
  if (a === 192 && b === 0 && c === 0) return true;
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true;
  // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 (benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true;
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true;
  // 224.0.0.0/4 (multicast) and 240.0.0.0/4 (reserved / broadcast)
  if (a >= 224) return true;
  return false;
}

function expandIpv6(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0].toLowerCase();
  // Handle IPv4-embedded suffix (e.g., ::ffff:127.0.0.1 or ::192.0.2.1)
  let normalized = withoutZone;
  const lastColon = withoutZone.lastIndexOf(":");
  if (lastColon !== -1 && withoutZone.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4Octets(withoutZone.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    normalized = `${withoutZone.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) return [];
    const out: number[] = [];
    for (const part of segment.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };

  const left = parseGroups(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseGroups(halves[1]);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 0) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Returns true if the supplied IPv4 or IPv6 literal belongs to loopback,
 * unspecified, private, link-local, metadata, CGNAT, multicast, or reserved ranges.
 */
export function isDisallowedIpAddress(rawIp: string): boolean {
  const cleaned = (rawIp || "").trim().replace(/^\[|\]$/g, "");
  if (!cleaned) return true;

  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 4) {
    const octets = parseIpv4Octets(cleaned);
    return !octets || isDisallowedIpv4Octets(octets);
  }

  if (ipVersion === 6) {
    const groups = expandIpv6(cleaned);
    if (!groups) return true;

    const allZeroPrefix6 =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;

    // :: (unspecified) and ::1 (loopback)
    if (allZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
      return true;
    }

    // IPv4-mapped (::ffff:a.b.c.d) or IPv4-compatible (::a.b.c.d)
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0xffff;
    if (isIpv4Mapped || allZeroPrefix6) {
      const octets = [
        (groups[6] >> 8) & 0xff,
        groups[6] & 0xff,
        (groups[7] >> 8) & 0xff,
        groups[7] & 0xff,
      ];
      return isDisallowedIpv4Octets(octets);
    }

    // Unique Local Addresses (fc00::/7)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // Link-local (fe80::/10)
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // Multicast (ff00::/8)
    if ((groups[0] & 0xff00) === 0xff00) return true;
    // 6to4 (2002::/16) — inspect embedded IPv4
    if (groups[0] === 0x2002) {
      const octets = [
        (groups[1] >> 8) & 0xff,
        groups[1] & 0xff,
        (groups[2] >> 8) & 0xff,
        groups[2] & 0xff,
      ];
      if (isDisallowedIpv4Octets(octets)) return true;
    }
    // Documentation range (2001:db8::/32)
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;

    return false;
  }

  return false;
}

/**
 * Validates that an outbound URL uses HTTPS, has no embedded credentials,
 * and does not target local, loopback, metadata, or private-network hosts/IPs.
 */
export function assertSafeHttpsUrl(
  rawUrl: string,
  contextLabel = "External AI provider"
): URL {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) {
    throw new ServerGeminiError(`${contextLabel} URL is required.`, {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ServerGeminiError(`${contextLabel} URL is malformed.`, {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  if (parsed.protocol !== "https:") {
    throw new ServerGeminiError(`${contextLabel} endpoints strictly require HTTPS.`, {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  if (parsed.username || parsed.password) {
    throw new ServerGeminiError("Embedded URL credentials are not permitted.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const unbracketed = host.replace(/^\[|\]$/g, "");
  if (
    !unbracketed ||
    DISALLOWED_METADATA_HOSTS.has(unbracketed) ||
    DISALLOWED_HOST_PATTERNS.some((re) => re.test(unbracketed))
  ) {
    throw new ServerGeminiError(
      "Local, loopback, metadata, or private-network URLs are blocked.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  if (net.isIP(unbracketed) !== 0 && isDisallowedIpAddress(unbracketed)) {
    throw new ServerGeminiError(
      "Local, loopback, metadata, or private-network IP addresses are blocked.",
      { errorType: "unsupported", statusCode: 400 }
    );
  }

  return parsed;
}

/**
 * Resolves the target hostname via DNS and verifies every returned IP address
 * is publicly routable (mitigating DNS rebinding to loopback/private/metadata IPs).
 */
export async function assertSafeResolvedHostname(
  parsedUrl: URL,
  options?: { skipDnsLookup?: boolean }
): Promise<void> {
  if (options?.skipDnsLookup) return;

  const host = parsedUrl.hostname.toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
  if (net.isIP(host) !== 0) {
    if (isDisallowedIpAddress(host)) {
      throw new ServerGeminiError(
        "Local, loopback, metadata, or private-network IP addresses are blocked.",
        { errorType: "unsupported", statusCode: 400 }
      );
    }
    return;
  }

  const lookupFn: DnsLookupFn =
    customDnsLookup ||
    (async (hostname: string) => {
      const results = await dns.lookup(hostname, { all: true, verbatim: true });
      return results.map((r) => ({ address: r.address, family: r.family }));
    });

  let addresses: ResolvedAddress[];
  try {
    addresses = await lookupFn(host);
  } catch {
    throw new ServerGeminiError(
      `Unable to resolve external provider hostname "${host}".`,
      { errorType: "network", statusCode: 502 }
    );
  }

  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw new ServerGeminiError(
      `External provider hostname "${host}" returned no DNS records.`,
      { errorType: "network", statusCode: 502 }
    );
  }

  for (const entry of addresses) {
    if (isDisallowedIpAddress(entry.address)) {
      throw new ServerGeminiError(
        "Resolved provider IP address is blocked (private, loopback, link-local, or metadata range).",
        { errorType: "unsupported", statusCode: 400 }
      );
    }
  }
}

export function isRedirectHttpStatus(status: number): boolean {
  return status >= 300 && status < 400 && status !== 304;
}

/**
 * Rejects upstream HTTP redirects cleanly so redirects can never bypass outbound
 * URL/DNS validation or forward sensitive Authorization headers to a different host.
 */
export function assertNoUnsafeRedirect(
  response: globalThis.Response,
  requestUrl: URL
): void {
  if (!isRedirectHttpStatus(response.status)) return;

  const location = (response.headers.get("location") || "").trim();
  if (location) {
    try {
      const target = new URL(location, requestUrl);
      assertSafeHttpsUrl(target.toString(), "Redirect destination");
    } catch {
      throw new ServerGeminiError(
        "Upstream redirect to an unsafe or non-HTTPS destination was blocked.",
        { errorType: "unsupported", statusCode: 400 }
      );
    }
  }
  throw new ServerGeminiError(
    `Upstream HTTP redirect (${response.status}) was blocked for security.`,
    { errorType: "network", statusCode: 502 }
  );
}
