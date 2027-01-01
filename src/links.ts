import type { SourceKind, SourceLink, SourceProvider } from "./types.ts";
import { INSTAGRAM_ALL_HOSTS as INSTAGRAM_HOSTS, normalizeHost, THREADS_HOSTS } from "./lib/host.ts";

const FACEBOOK_HOSTS = new Set(["facebook.com", "www.facebook.com", "m.facebook.com", "mbasic.facebook.com"]);
const TIKTOK_HOSTS = new Set(["tiktok.com", "www.tiktok.com", "m.tiktok.com", "vt.tiktok.com", "vm.tiktok.com"]);
const TWITTER_HOSTS = new Set(["x.com", "www.x.com", "mobile.x.com", "twitter.com", "www.twitter.com", "mobile.twitter.com", "m.twitter.com"]);
const REDDIT_HOSTS = new Set(["reddit.com", "www.reddit.com", "old.reddit.com", "new.reddit.com", "m.reddit.com", "embed.reddit.com", "redd.it", "www.redd.it"]);

interface ParsedLink {
  url: string;
  kind: SourceKind;
  provider: SourceProvider;
}

function isSocialHost(hostname: string): boolean {
  return FACEBOOK_HOSTS.has(hostname) || INSTAGRAM_HOSTS.has(hostname) || THREADS_HOSTS.has(hostname) || TIKTOK_HOSTS.has(hostname) || TWITTER_HOSTS.has(hostname) || REDDIT_HOSTS.has(hostname);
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
  if (!url || !FACEBOOK_HOSTS.has(normalizeHost(url.hostname))) return null;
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
  if (!url || !INSTAGRAM_HOSTS.has(normalizeHost(url.hostname))) return null;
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
  } else if ((match = path.match(/^\/share\/(p|reel|reels|tv)\/([A-Za-z0-9_-]+)$/i))) {
    // Instagram app share links (instagram.com/share/<token>, /share/p/<token>,
    // /share/reel/<token>) redirect to the real /p/<code>/ or /reel/<code>/
    // post when resolved; keep the share path and let the resolver follow it.
    const isPhoto = match[1]!.toLowerCase() === "p";
    kind = isPhoto ? "photo_post" : "reel";
    canonicalPath = `/share/${isPhoto ? "p" : "reel"}/${match[2]}/`;
  } else if ((match = path.match(/^\/share\/([A-Za-z0-9_-]+)$/))) {
    kind = "photo_post";
    canonicalPath = `/share/${match[1]}/`;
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
  if (!url || !THREADS_HOSTS.has(normalizeHost(url.hostname))) return null;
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
  if (!url) return null;
  const host = normalizeHost(url.hostname);
  if (!TIKTOK_HOSTS.has(host)) return null;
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
  if (!url || !TWITTER_HOSTS.has(normalizeHost(url.hostname))) return null;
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

/**
 * Reddit links are resolved through the official embed page
 * (embed.reddit.com), so the canonical URL keeps the subreddit, post id and
 * slug when present and drops every tracking query (utm_*, mweb_loid,
 * target_user, share_id...). App share links /r/<sub>/s/<token> stay share
 * URLs; the resolver follows their 301 to the canonical post. redd.it/<id>
 * short links become /comments/<id>/ (the resolver fills in the subreddit
 * from the embed page). Comment permalinks (/r/<sub>/comments/<post>/comment/
 * <commentId>/ or the older /r/<sub>/comments/<post>/<slug>/<commentId>/
 * form) keep the comment id so the resolver can load the comment embed.
 */
function parseRedditUrl(value: string): ParsedLink | null {
  const url = basicUrl(value);
  if (!url) return null;
  const host = normalizeHost(url.hostname);
  if (!REDDIT_HOSTS.has(host)) return null;
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  const post = (subreddit: string | null, id: string, slug: string | null): ParsedLink => {
    const cleanId = id.toLowerCase();
    const base = subreddit ? `/r/${subreddit}/comments/${cleanId}` : `/comments/${cleanId}`;
    return { url: `https://www.reddit.com${base}/${slug ? `${slug}/` : ""}`, kind: "photo_post", provider: "reddit" };
  };
  if (host === "redd.it" || host === "www.redd.it") {
    const match = path.match(/^\/([A-Za-z0-9]{4,12})$/);
    return match ? post(null, match[1]!, null) : null;
  }
  const share = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/s\/([A-Za-z0-9_-]{4,32})$/);
  if (share) return { url: `https://www.reddit.com/r/${share[1]!}/s/${share[2]!}`, kind: "photo_post", provider: "reddit" };
  // Comment permalinks: /r/<sub>/comments/<post>/comment/<commentId>/ and the
  // older /r/<sub>/comments/<post>/<slug>/<commentId>/ form (comment ids can be
  // longer than post ids). Both normalize to the /comment/<commentId>/ URL.
  const comment = (subreddit: string | null, postId: string, commentId: string): ParsedLink => {
    const base = subreddit ? `/r/${subreddit}/comments/${postId}/comment/${commentId}` : `/comments/${postId}/comment/${commentId}`;
    return { url: `https://www.reddit.com${base}/`, kind: "photo_post", provider: "reddit" };
  };
  const withSubComment = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/comments\/([A-Za-z0-9]{4,12})\/[A-Za-z0-9_%-]{1,200}\/([A-Za-z0-9]{4,20})$/i);
  if (withSubComment) return comment(withSubComment[1]!, withSubComment[2]!.toLowerCase(), withSubComment[3]!.toLowerCase());
  const bareComment = path.match(/^\/comments\/([A-Za-z0-9]{4,12})\/[A-Za-z0-9_%-]{1,200}\/([A-Za-z0-9]{4,20})$/i);
  if (bareComment) return comment(null, bareComment[1]!.toLowerCase(), bareComment[2]!.toLowerCase());
  const withSub = path.match(/^\/r\/([A-Za-z0-9_]{1,32})\/comments\/([A-Za-z0-9]{4,12})(?:\/([A-Za-z0-9_%-]{1,200}))?/i);
  if (withSub) return post(withSub[1]!, withSub[2]!, withSub[3] ?? null);
  const bare = path.match(/^\/comments\/([A-Za-z0-9]{4,12})(?:\/([A-Za-z0-9_%-]{1,200}))?/i);
  if (bare) return post(null, bare[1]!, bare[2] ?? null);
  const gallery = path.match(/^\/gallery\/([A-Za-z0-9]{4,12})$/i);
  if (gallery) return post(null, gallery[1]!, null);
  return null;
}

export function canonicalFacebookUrl(value: string): { url: string; kind: SourceKind } | null {
  const parsed = parseFacebookUrl(value);
  return parsed ? { url: parsed.url, kind: parsed.kind } : null;
}

/**
 * Hashtag/tag/search pages on the supported social hosts are navigation
 * pages, not posts. Telegram clients turn a hashtag (or pasted markdown like
 * `[#tag](url)`) into a `text_link` entity whose URL can be a hashtag page —
 * e.g. `https://www.facebook.com/hashtag/iosmanager?__cft__[0]=...` — so a
 * plain post that merely mentions hashtags must never be mistaken for a social
 * post link (which would show the download-failed notice and block AI replies).
 */
export function isHashtagPageUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const host = normalizeHost(url.hostname);
  const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "") || "/";
  if (FACEBOOK_HOSTS.has(host)) return /^\/hashtag\/[^/]+$/i.test(path) || /^\/search(?:\/.*)?$/i.test(path);
  if (INSTAGRAM_HOSTS.has(host)) return /^\/explore\/tags\/[^/]+$/i.test(path) || /^\/explore\/search\//i.test(path);
  if (THREADS_HOSTS.has(host)) return /^\/search$/i.test(path) || /^\/tag\/[^/]+$/i.test(path);
  if (TIKTOK_HOSTS.has(host)) return /^\/tag\/[^/]+$/i.test(path) || /^\/search$/i.test(path);
  if (TWITTER_HOSTS.has(host)) return /^\/hashtag\/[^/]+$/i.test(path) || /^\/search$/i.test(path);
  if (REDDIT_HOSTS.has(host)) return /^\/search$/i.test(path) || /^\/r\/[^/]+\/search$/i.test(path);
  return false;
}

export function canonicalSocialUrl(value: string): ParsedLink | null {
  if (isHashtagPageUrl(value)) return null;
  return parseFacebookUrl(value) ?? parseInstagramUrl(value) ?? parseThreadsUrl(value) ?? parseTikTokUrl(value) ?? parseTwitterUrl(value) ?? parseRedditUrl(value);
}

type MessageLinks = Pick<TelegramMessage, "text" | "caption" | "entities" | "caption_entities">;

const URL_IN_TEXT = /https?:\/\/[^\s<>"']+/gi;
const TRAILING_PUNCTUATION = /[.,!?;:，。！？；：]$/;

/** Every URL candidate in a Telegram message's text/caption and text_link entities. */
function messageUrlCandidates(message: MessageLinks): string[] {
  const candidates: string[] = [];
  for (const [text, entities] of [[message.text, message.entities], [message.caption, message.caption_entities]] as const) {
    if (!text) continue;
    for (const match of text.match(URL_IN_TEXT) || []) candidates.push(trimTrailingPunctuation(match));
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) candidates.push(trimTrailingPunctuation(entity.url));
    }
  }
  return candidates;
}

function candidateHost(candidate: string): string | null {
  try {
    return normalizeHost(new URL(candidate).hostname);
  } catch {
    return null;
  }
}

export function extractSocialLinks(message: MessageLinks): SourceLink[] {
  const seen = new Set<string>();
  const links: SourceLink[] = [];
  for (const candidate of messageUrlCandidates(message)) {
    const parsed = canonicalSocialUrl(candidate);
    if (!parsed || seen.has(parsed.url)) continue;
    seen.add(parsed.url);
    links.push({ originalUrl: parsed.url, canonicalUrl: parsed.url, kind: parsed.kind, provider: parsed.provider, position: 0 });
  }
  return links.slice(0, 3).map((link, position) => ({ ...link, position }));
}

export function extractFacebookLinks(message: MessageLinks): SourceLink[] {
  return extractSocialLinks(message)
    .filter((link) => link.provider === "facebook")
    .map((link, position) => ({ ...link, position }));
}

export function trimTrailingPunctuation(value: string): string {
  let url = value;
  while (url && TRAILING_PUNCTUATION.test(url)) url = url.slice(0, -1);
  while (url.endsWith(")")) {
    let open = 0;
    let close = 0;
    for (const char of url) {
      if (char === "(") open++;
      else if (char === ")") close++;
    }
    if (close <= open) break;
    url = url.slice(0, -1);
  }
  return url;
}

/** One URL candidate of a message, described without exposing its text (host/provider/flags only). */
export interface LinkCandidateDetails {
  /** Where the candidate came from: message text, a text_link entity's URL, or the caption equivalents. */
  source: "text" | "text_link" | "caption" | "caption_text_link";
  /** Lower-case hostname, or null when the candidate is not a parseable http(s) URL. */
  host: string | null;
  /** True when the host is a supported social network host and the path is not a hashtag/tag/search page. */
  social: boolean;
  /** True when the candidate is a hashtag/tag/search page on a social host (ignored as a post link). */
  hashtagPage: boolean;
  /** Provider when the candidate parses to a supported post link. */
  provider: SourceProvider | null;
  /** Post kind when the candidate parses to a supported post link. */
  kind: SourceKind | null;
  /** Candidate length in characters (never the candidate text itself). */
  length: number;
}

function candidateDetails(value: string, source: LinkCandidateDetails["source"]): LinkCandidateDetails {
  const host = candidateHost(value);
  const hashtagPage = isHashtagPageUrl(value);
  const parsed = canonicalSocialUrl(value);
  return {
    source,
    host,
    social: Boolean(host && isSocialHost(host) && !hashtagPage),
    hashtagPage,
    provider: parsed?.provider ?? null,
    kind: parsed?.kind ?? null,
    length: value.length,
  };
}

/**
 * Every URL candidate in a message with its host, provider and kind (never the
 * URL text or path). Used by the admin-only /linkdebug command to see what the
 * Worker actually received from Telegram (text vs text_link entity URLs, hosts).
 */
export function describeLinkCandidates(message: MessageLinks): LinkCandidateDetails[] {
  const details: LinkCandidateDetails[] = [];
  for (const [text, entities, textSource, linkSource] of [
    [message.text, message.entities, "text", "text_link"],
    [message.caption, message.caption_entities, "caption", "caption_text_link"],
  ] as const) {
    if (!text) continue;
    for (const match of text.match(URL_IN_TEXT) || []) details.push(candidateDetails(trimTrailingPunctuation(match), textSource));
    for (const entity of entities || []) {
      if (entity.type === "text_link" && entity.url) details.push(candidateDetails(trimTrailingPunctuation(entity.url), linkSource));
    }
  }
  return details;
}

export function hasSocialUrl(message: MessageLinks): boolean {
  for (const candidate of messageUrlCandidates(message)) {
    if (isHashtagPageUrl(candidate)) continue;
    const host = candidateHost(candidate);
    if (host && isSocialHost(host)) return true;
  }
  return false;
}

export function hasFacebookUrl(message: MessageLinks): boolean {
  for (const candidate of messageUrlCandidates(message)) {
    if (isHashtagPageUrl(candidate)) continue;
    const host = candidateHost(candidate);
    if (host && FACEBOOK_HOSTS.has(host)) return true;
  }
  return false;
}

export interface TelegramEntity {
  type: string;
  url?: string;
  user?: TelegramUser;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel" | string;
}

/** Telegram RichText: plain string, list of rich text, or a typed rich text object. */
export type RichTextValue = string | RichTextValue[] | RichTextObject;

export interface RichTextObject {
  type?: string;
  text?: RichTextValue;
  expression?: string;
  url?: string;
  user?: TelegramUser;
}

/** One Telegram RichBlock (paragraph, heading, list, table, blockquote...). Only the fields read here are typed. */
export interface RichBlock {
  type?: string;
  text?: RichTextValue;
  size?: number;
  language?: string;
  blocks?: RichBlock[];
  summary?: RichTextValue;
  credit?: RichTextValue;
  items?: {
    label?: string;
    blocks?: RichBlock[];
    has_checkbox?: boolean;
    is_checked?: boolean;
    value?: number;
  }[];
  cells?: { text?: RichTextValue }[][];
  buttons?: { text?: RichTextValue }[];
  expression?: string;
}

/** Content of a message sent as a Telegram rich message (Bot API 10.2+). */
export interface RichMessage {
  blocks?: RichBlock[];
  is_rtl?: boolean;
}

/** Quoted part of the replied-to message (a manual quote or an automatic quote of the last message). */
export interface TextQuote {
  text?: string;
  rich_texts?: RichTextValue[];
  position?: number;
  is_manual?: boolean;
}

/** One size of a Telegram photo (the `photo` array holds several resolutions of the same image). */
export interface TelegramPhotoSize {
  file_id?: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

/** A Telegram document; image documents (sent "as file") can be read by the AI vision path. */
export interface TelegramDocument {
  file_id?: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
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
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
  animation?: unknown;
  audio?: unknown;
  voice?: unknown;
  sticker?: unknown;
  reply_to_message?: TelegramMessage;
  quote?: TextQuote;
  rich_message?: RichMessage;
  chat: TelegramChat;
  from?: TelegramUser;
  sender_chat?: { id: number; type: string; title?: string; username?: string };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}
