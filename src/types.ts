export interface Env {
  DB: D1Database;
  JOBS: Queue<LinkJob>;
  JOBS_DLQ?: Queue<DeadLetter>;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_ADMIN_ID: string;
  ALLOWED_CHAT_IDS: string;
  FACEBED_BASE_URL?: string;
  ALLOW_PARTIAL?: string;
  BROWSER_ENABLED?: string;
  TEST_QUEUE?: { send(message: unknown): Promise<void> };
}

export type SourceKind = "photo_post" | "reel" | "story";

export interface SourceLink {
  originalUrl: string;
  canonicalUrl: string;
  kind: SourceKind;
  position: number;
}

export interface LinkJob {
  id: string;
  chatId: string;
  messageId: number;
  threadId: number | null;
  updateId: number;
  links: SourceLink[];
  attempt: number;
}

export interface MediaCandidate {
  url: string;
  kind: "image" | "video";
  sourceField:
    | "og:image"
    | "og:video"
    | "hd_src_no_ratelimit"
    | "hd_src"
    | "sd_src_no_ratelimit"
    | "sd_src";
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

export type TerminalReason =
  | "no_media"
  | "access_denied"
  | "unsupported"
  | "truncated"
  | "too_large"
  | "not_best_quality"
  | "invalid_media"
  | "cancelled"
  | "publication_unknown";

export interface ItemOutcome {
  jobId: string;
  url: string;
  chatId: string;
  threadId: number | null;
  status: "published" | "skipped" | "unknown";
  telegramMessageIds?: number[];
  fileId?: string;
  reason?: TerminalReason;
  detail?: string;
}

export interface DeadLetter {
  job: LinkJob;
  code: string;
}

export interface Topic {
  chatId: string;
  threadId: number | null;
}
