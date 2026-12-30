import type { SourceKind, SourceLink } from "./types.ts";

const FACEBOOK_HOSTS = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com"]);

function isFacebookHostname(hostname: string): boolean {
  return FACEBOOK_HOSTS.has(hostname.toLowerCase().replace(/\.$/, ""));
}

export function canonicalFacebookUrl(value: string): { url: string; kind: SourceKind } | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!isFacebookHostname(hostname) || url.username || url.password || url.port && url.port !== "443") return null;

  url.protocol = "https:";
  url.hostname = "www.facebook.com";
  url.port = "";
  url.hash = "";
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
  let kind: SourceKind | null = null;
  if (/^\/stories\/[^/]+(?:\/[^/]+)?(?:\/\d+)?$/i.test(path)) kind = "story";
  if (/^\/share\/p\/[^/]+$/i.test(path)) kind = "photo_post";
  // Generic Facebook share links use a single short code, e.g. /share/1DemoWatchFf/.
  if (kind === null && /^\/share\/[^/]+$/i.test(path)) kind = "photo_post";
  if (/^\/share\/(?:r|v)\/[^/]+$/i.test(path) || /^\/reel\/\d+$/i.test(path) || /^\/[^/]+\/(?:videos|reel)\/\d+$/i.test(path)) kind = "reel";
  if (/^\/watch$/i.test(path) && /^\d+$/.test(url.searchParams.get("v") || "")) kind = "reel";
  if (/^\/(?:posts\/pfbid[^/]+|[^/]+\/posts\/[^/]+|permalink\.php)$/i.test(path)) kind = "photo_post";
  if (!kind) return null;
  if (path !== "watch") {
    if (path === "/permalink.php" && (!/^\d+$/.test(url.searchParams.get("story_fbid") || "") || !/^\d+$/.test(url.searchParams.get("id") || ""))) return null;
    const preserved = ["v", "story_fbid", "id"];
    for (const key of [...url.searchParams.keys()]) if (!preserved.includes(key)) url.searchParams.delete(key);
  }
  url.pathname = path === "/" ? path : path.endsWith("/") ? path : `${path}/`;
  return { url: url.toString(), kind };
}

export function extractFacebookLinks(message: Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">): SourceLink[] {
  const seen = new Set<string>();
  const links: SourceLink[] = [];
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]] as const) {
    if (!text) continue;
    const candidates = [...(text.match(/https?:\/\/[^\s<>"']+/gi) || [])];
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) candidates.push(entity.url);
    }
    for (const candidate of candidates.map(trimTrailingPunctuation)) {
      const parsed = canonicalFacebookUrl(candidate);
      if (!parsed || seen.has(parsed.url)) continue;
      seen.add(parsed.url);
      links.push({ originalUrl: parsed.url, canonicalUrl: parsed.url, kind: parsed.kind, position: 0 });
    }
  }
  return links.slice(0, 3).map((link, position) => ({ ...link, position }));
}

export function trimTrailingPunctuation(value: string): string {
  let url = value;
  while (/[.,!?;:，。！？；：]$/.test(url)) url = url.slice(0, -1);
  while (url.endsWith(")") && (url.match(/\)/g)?.length || 0) > (url.match(/\(/g)?.length || 0)) url = url.slice(0, -1);
  return url;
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
        if (isFacebookHostname(new URL(candidate).hostname)) return true;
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
