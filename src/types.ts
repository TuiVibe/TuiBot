export interface Env {
  JOBS: Queue<QueueJob>;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_ADMIN_ID: string;
  ALLOWED_CHAT_IDS: string;
  FACEBED_BASE_URL?: string;
  BROWSER_ENABLED?: string;
  AI_API_KEY?: string;
  AI_BASE_URL?: string;
  AI_MODEL?: string;
  AI_SYSTEM_PROMPT?: string;
  AI_BLOCKED_USER_IDS?: string;
  TELEGRAM_BOT_USERNAME?: string;
  INSTAGRAM_COOKIE?: string;
  THREADS_COOKIE?: string;
  BOT_LANGUAGE?: string;
}

export type SourceKind = "photo_post" | "reel" | "story";
export type SourceProvider = "facebook" | "instagram" | "threads" | "tiktok" | "twitter" | "reddit";

export interface SourceLink {
  originalUrl: string;
  canonicalUrl: string;
  kind: SourceKind;
  provider: SourceProvider;
  position: number;
}

export interface LinkJob {
  kind?: "media";
  id: string;
  chatId: string;
  messageId: number;
  threadId: number | null;
  updateId: number;
  links: SourceLink[];
  loadingMessageId?: number;
}

/** One AI chat turn queued from the webhook; the answer replaces the placeholder. */
export interface AiJob {
  kind: "ai";
  id: string;
  chatId: string;
  threadId: number | null;
  messageId: number;
  updateId: number;
  loadingMessageId?: number;
  prompt: string;
  senderName?: string;
  replyContext?: string;
  replyQuote?: string;
  /** Raw zero-width conversation-chain carrier read from the replied-to bot answer. */
  historyCarrier?: string;
  /** Telegram file_id values of images attached to the message or to the replied-to message. */
  imageFileIds?: string[];
}

export type QueueJob = LinkJob | AiJob;

export interface MediaCandidate {
  url: string;
  kind: "image" | "video";
  sourceField:
    | "og:image"
    | "og:video"
    | "hd_src_no_ratelimit"
    | "hd_src"
    | "sd_src_no_ratelimit"
    | "sd_src"
    | "instagram_photo"
    | "instagram_video"
    | "twitter_photo"
    | "twitter_video"
    | "threads_photo"
    | "threads_video"
    | "tiktok_photo"
    | "tiktok_video"
    | "reddit_photo"
    | "reddit_video";
  width?: number;
  height?: number;
}

export interface ResolvedMedia {
  kind: "image" | "video";
  sourceUrl: string;
  size: number | null;
  contentType: string;
  width?: number;
}

export interface ResolvedPost {
  link: SourceLink;
  media: MediaCandidate[];
  completeness: "complete" | "truncated";
  author?: string;
  description?: string;
}

export interface Topic {
  chatId: string;
  threadId: number | null;
}
