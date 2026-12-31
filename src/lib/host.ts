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

/**
 * Canonical host/origin constants shared by `links.ts` (link recognition) and
 * the resolvers (`expectHost` checks, canonical link building).
 */

/** Instagram hosts a canonical `/p/<code>/` or `/reel/<code>/` page lives on. */
export const INSTAGRAM_PAGE_HOSTS: ReadonlySet<string> = new Set([
  "instagram.com", "www.instagram.com", "m.instagram.com",
]);

/** Every Instagram host (including the `instagr.am` short domain) links.ts accepts. */
export const INSTAGRAM_ALL_HOSTS: ReadonlySet<string> = new Set([
  ...INSTAGRAM_PAGE_HOSTS, "instagr.am", "www.instagr.am",
]);

/** Every Threads host (threads.com and the legacy threads.net domain). */
export const THREADS_HOSTS: ReadonlySet<string> = new Set([
  "threads.com", "www.threads.com", "m.threads.com",
  "threads.net", "www.threads.net", "m.threads.net",
]);

/** Canonical public Threads origin used for resolved/canonical links. */
export const PUBLIC_THREADS_ORIGIN = "https://www.threads.com";

/** Canonical public Instagram origin used for resolved/canonical links. */
export const PUBLIC_INSTAGRAM_ORIGIN = "https://www.instagram.com";
