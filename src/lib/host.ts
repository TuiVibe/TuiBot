/** Normalize a hostname for comparisons: lowercase, no trailing dot. */
export function normalizeHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "");
}

/** True when hostname equals domain or is a subdomain of it. */
export function hostIs(hostname: string, domain: string): boolean {
  const normalized = normalizeHost(hostname);
  const base = domain.toLowerCase();
  return normalized === base || normalized.endsWith(`.${base}`);
}

/** True when the hostname is contained in an exact-host allowlist. */
export function hostInSet(hostname: string, hosts: ReadonlySet<string>): boolean {
  return hosts.has(normalizeHost(hostname));
}
