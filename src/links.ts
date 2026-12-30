import type { SourceKind, SourceLink, SourceProvider } from "./types.ts";

const FACEBOOK_HOSTS = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com"]);
const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com", "m.instagram.com", "instagr.am", "www.instagr.am"]);
const THREADS_HOSTS = new Set(["threads.com", "www.threads.com", "m.threads.com", "threads.net", "www.threads.net", "m.threads.net"]);
const TIKTOK_HOSTS = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com", "vt.tiktok.com", "vm.tiktok.com"]);
const TWITTER_HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "m.twitter.com"]);

interface ParsedLink {
  url: string;
  kind: SourceKind;
  provider: SourceProvider;
}

function normalizedHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

function isFacebookHost(hostname: string): boolean {
  return FACEBOOK_HOSTS.has(hostname);
}

function isInstagramHost(hostname: string): boolean {
  return INSTAGRAM_HOSTS.has(hostname);
}

function isThreadsHost(hostname: string): boolean {
  return THREADS_HOSTS.has(hostname);
}

function isTikTokHost(hostname: string): boolean {
  return TIKTOK_HOSTS.has(hostname);
}

function isTwitterHost(hostname: string): boolean {
  return TWITTER_HOSTS.has(hostname);
}

function isSocialHost(hostname: string): boolean {
  return isFacebookHost(hostname) || isInstagramHost(hostname) || isThreadsHost(hostname) || isTikTokHost(hostname) || isTwitterHost(hostname);
}

function basicUrl(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port && url.port !== "443") return null;
  return url;
}

function parseFacebookUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url || !isFacebookHost(normalizedHost(url))) return null;
  url.protocol = "https:";
  url.hostname = "www.facebook.com";
  url.port = "";
  url.hash = "";
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
  let kind: SourceKind | null = null;
  let canonicalPath = path;
  if (/^\/stories\/[^/]+(?:\/[^/]+)?(?:\/\d+)?$/i.test(path)) kind = "story";
  if (/^\/share\/p\/[^/]+$/i.test(path)) kind = "photo_post";
  // Generic Facebook share links use a single short code, e.g. /share/1DemoWatchFf/.
  if (kind === null && /^\/share\/[^/]+$/i.test(path)) kind = "photo_post";
  if (/^\/share\/(?:r|v)\/[^/]+$/i.test(path) || /^\/reel\/\d+$/i.test(path) || /^\/[^/]+\/(?:videos|reel)\/\d+$/i.test(path)) kind = "reel";
  if (/^\/watch$/i.test(path) && /^\d+$/.test(url.searchParams.get("v") || "")) kind = "reel";
  if (/^\/(?:posts\/pfbid[^/]+|[^/]+\/posts\/[^/]+|permalink\.php)$/i.test(path)) kind = "photo_post";
  // Legacy/permalink story.php links: /story.php?story_fbid=<pfbid...|numeric>&id=<owner>.
  // Facebed and the direct public fallback resolve this route without requiring login.
  if (/^\/story\.php$/i.test(path)) {
    const storyFbid = url.searchParams.get("story_fbid") || "";
    const ownerId = url.searchParams.get("id") || "";
    const validFbid = /^(?:pfbid[0-9A-Za-z]+|\d+)$/.test(storyFbid);
    const validOwner = ownerId !== "" && /^\d+$/.test(ownerId);
    if (!validFbid || ownerId !== "" && !validOwner || ownerId === "" && !storyFbid.startsWith("pfbid")) return null;
    kind = "photo_post";
    canonicalPath = "/story.php";
  }
  // Public group post links: /groups/<group>/permalink/<post>/ or /groups/<group>/posts/<post>/.
  // Facebed and the direct fallback both resolve the canonical /posts/ form.
  const groupPost = path.match(/^\/groups\/([^/]+)\/(?:permalink|posts)\/([^/]+)$/i);
  if (groupPost) {
    kind = "photo_post";
    canonicalPath = `/groups/${groupPost[1]!}/posts/${groupPost[2]!}`;
  }
  // Group feed links put the post id in the query string:
  // /groups/<group>/?multi_permalinks=<post>[,...]&notif_id=...
  const groupFeed = !kind ? path.match(/^\/groups\/([^/]+)$/i) : null;
  if (groupFeed) {
    const multi = url.searchParams.get("multi_permalinks") || "";
    const first = multi.split(",").map((value) => value.trim()).find((value) => /^\d+$/.test(value));
    if (first) {
      kind = "photo_post";
      canonicalPath = `/groups/${groupFeed[1]!}/posts/${first}`;
    }
  }
  if (!kind) return null;
  if (path !== "watch") {
    if (path === "/permalink.php" && (!/^\d+$/.test(url.searchParams.get("story_fbid") || "") || !/^\d+$/.test(url.searchParams.get("id") || ""))) return null;
    const preserved = ["v", "story_fbid", "id"];
    for (const key of [...url.searchParams.keys()]) if (!preserved.includes(key)) url.searchParams.delete(key);
  }
  url.pathname = canonicalPath.endsWith("/") || canonicalPath.endsWith(".php") ? canonicalPath : `${canonicalPath}/`;
  return { url: url.toString(), kind, provider: "facebook" };
}

function parseInstagramUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url || !isInstagramHost(normalizedHost(url))) return null;
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  let kind: SourceKind | null = null;
  let canonicalPath: string | null = null;
  let match: RegExpMatchArray | null;
  if ((match = path.match(/^\/p\/([A-Za-z0-9_-]+)$/))) {
    kind = "photo_post";
    canonicalPath = `/p/${match[1]}/`;
  } else if ((match = path.match(/^\/(?:reel|reels|tv)\/([A-Za-z0-9_-]+)$/))) {
    kind = "reel";
    canonicalPath = `/reel/${match[1]}/`;
  } else if ((match = path.match(/^\/(?:[A-Za-z0-9_.]+)\/p\/([A-Za-z0-9_-]+)$/))) {
    kind = "photo_post";
    canonicalPath = `/p/${match[1]}/`;
  } else if ((match = path.match(/^\/(?:[A-Za-z0-9_.]+)\/(?:reel|reels|tv)\/([A-Za-z0-9_-]+)$/))) {
    kind = "reel";
    canonicalPath = `/reel/${match[1]}/`;
  } else if ((match = path.match(/^\/stories\/([A-Za-z0-9_.]+)\/(\d+)$/))) {
    kind = "story";
    canonicalPath = `/stories/${match[1]}/${match[2]}/`;
  }
  if (!kind || !canonicalPath) return null;
  return { url: `https://www.instagram.com${canonicalPath}`, kind, provider: "instagram" };
}

function parseThreadsUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url || !isThreadsHost(normalizedHost(url))) return null;
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  let canonicalPath: string | null = null;
  let match: RegExpMatchArray | null;
  if ((match = path.match(/^\/@([A-Za-z0-9_.]+)\/post\/([A-Za-z0-9_-]+)$/))) {
    canonicalPath = `/@${match[1]}/post/${match[2]}`;
  } else if ((match = path.match(/^\/t\/([A-Za-z0-9_-]+)$/))) {
    canonicalPath = `/t/${match[1]}`;
  } else if ((match = path.match(/^\/share\/([A-Za-z0-9_-]+)$/))) {
    canonicalPath = `/share/${match[1]}`;
  }
  if (!canonicalPath) return null;
  return { url: `https://www.threads.com${canonicalPath}`, kind: "photo_post", provider: "threads" };
}

function parseTikTokUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url || !isTikTokHost(normalizedHost(url))) return null;
  const host = normalizedHost(url);
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  let canonicalPath: string | null = null;
  let kind: SourceKind = "photo_post";
  let match: RegExpMatchArray | null;
  if ((match = path.match(/^\/@([A-Za-z0-9_.]+)\/(video|photo)\/(\d{2,20})$/))) {
    canonicalPath = `/@${match[1]}/${match[2]}/${match[3]}`;
    kind = match[2] === "video" ? "reel" : "photo_post";
  } else if ((match = path.match(/^\/t\/([A-Za-z0-9_-]+)$/))) {
    canonicalPath = `/t/${match[1]}`;
  } else if ((match = path.match(/^\/v\/(\d+)\.html$/))) {
    canonicalPath = `/@i/video/${match[1]}`;
    kind = "reel";
  } else if ((host === "vm.tiktok.com" || host === "vt.tiktok.com") && (match = path.match(/^\/([A-Za-z0-9_-]+)$/))) {
    canonicalPath = `/t/${match[1]}`;
  }
  if (!canonicalPath) return null;
  return { url: `https://www.tiktok.com${canonicalPath}`, kind, provider: "tiktok" };
}

function parseTwitterUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url || !isTwitterHost(normalizedHost(url))) return null;
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  let match: RegExpMatchArray | null;
  let handle = "i";
  let id: string;
  if ((match = path.match(/^\/i\/web\/status\/(\d{2,20})(?:\/(?:photo|video)\/\d+)?$/))) {
    id = match[1]!;
  } else if ((match = path.match(/^\/i\/status\/(\d{2,20})(?:\/(?:photo|video)\/\d+)?$/))) {
    id = match[1]!;
  } else if ((match = path.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{2,20})(?:\/(?:photo|video)\/\d+)?$/))) {
    handle = match[1]!;
    id = match[2]!;
  } else {
    return null;
  }
  return { url: `https://x.com/${handle}/status/${id}`, kind: "photo_post", provider: "twitter" };
}

export function canonicalFacebookUrl(value: string): { url: string; kind: SourceKind } | null {
  const parsed = parseFacebookUrl(value);
  return parsed ? { url: parsed.url, kind: parsed.kind } : null;
}

export function canonicalSocialUrl(value: string): ParsedLink | null {
  return parseFacebookUrl(value) ?? parseInstagramUrl(value) ?? parseThreadsUrl(value) ?? parseTikTokUrl(value) ?? parseTwitterUrl(value);
}

export function extractSocialLinks(message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">): SourceLink[] {
  const seen = new Set<string>();
  const links: SourceLink[] = [];
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]] as const) {
    if (!text) continue;
    const candidates = [...(text.match(/https?:\/\/[^\s<>"']+/gi) || [])];
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) candidates.push(entity.url);
    }
    for (const candidate of candidates.map(trimTrailingPunctuation)) {
      const parsed = canonicalSocialUrl(candidate);
      if (!parsed || seen.has(parsed.url)) continue;
      seen.add(parsed.url);
      links.push({ originalUrl: parsed.url, canonicalUrl: parsed.url, kind: parsed.kind, provider: parsed.provider, position: 0 });
    }
  }
  return links.slice(0, 3).map((link, position) => ({ ...link, position }));
}

export function extractFacebookLinks(message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">): SourceLink[] {
  return extractSocialLinks(message)
    .filter((link) => link.provider === "facebook")
    .map((link, position) => ({ ...link, position }));
}

export function trimTrailingPunctuation(value: string): string {
  let url = value;
  while (/[.,!?;:，。！？；：]$/.test(url)) url = url.slice(0, -1);
  while (url.endsWith(")") && (url.match(/\)/g)?.length || 0) > (url.match(/\(/g)?.length || 0)) url = url.slice(0, -1);
  return url;
}

export function hasSocialUrl(message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">): boolean {
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]] as const) {
    if (!text) continue;
    const candidates = [...(text.match(/https?:\/\/[^\s<>"']+/gi) || [])];
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) candidates.push(entity.url);
    }
    for (const candidate of candidates.map(trimTrailingPunctuation)) {
      try {
        if (isSocialHost(normalizedHost(new URL(candidate)))) return true;
      } catch {
        // Ignore malformed URLs and continue looking for a valid social link.
      }
    }
  }
  return false;
}

export function hasFacebookUrl(message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">): boolean {
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]] as const) {
    if (!text) continue;
    const candidates = [...(text.match(/https?:\/\/[^\s<>"']+/gi) || [])];
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) candidates.push(entity.url);
    }
    for (const candidate of candidates.map(trimTrailingPunctuation)) {
      try {
        if (isFacebookHost(normalizedHost(new URL(candidate)))) return true;
      } catch {
        // Ignore malformed URLs and continue looking for a valid Facebook link.
      }
    }
  }
  return false;
}

export interface TelegramEntity {
  type: string;
  url?: string;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel" | string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  text?: string;
  caption?: string;
  entities?: TelegramEntity[];
  caption_entities?: TelegramEntity[];
  message_thread_id?: number;
  media_group_id?: string;
  video?: { file_id?: string };
  chat: TelegramChat;
  from?: TelegramUser;
  sender_chat?: { id: number; type: string };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}
