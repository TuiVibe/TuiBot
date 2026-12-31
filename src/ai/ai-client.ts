import { isObject } from "../lib/json.ts";
import { OperationError, readTextBounded } from "../lib/util.ts";
import { PUBLIC_BOT_UA } from "../sources/shared.ts";

export type AiChatRole = "system" | "user" | "assistant";

export interface AiTextPart {
  type: "text";
  text: string;
}

/** Inline image part (`data:<mime>;base64,...`); never a URL that contains a secret token. */
export interface AiImagePart {
  type: "image_url";
  image_url: { url: string };
}

export type AiContentPart = AiTextPart | AiImagePart;

export interface AiChatMessage {
  role: AiChatRole;
  content: string | AiContentPart[];
}

/** Endpoint settings read from the protected Worker environment (never hardcoded). */
export interface AiEndpointConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface AiCompletionResult {
  content: string;
  elapsedMs: number;
  status: number;
}

export const AI_MAX_RESPONSE_CHARS = 3_500;
const AI_RESPONSE_MAX_BYTES = 200_000;
const AI_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Call an OpenAI-compatible `POST {baseUrl}/v1/chat/completions` endpoint and
 * return the trimmed assistant text. Only the endpoint, model and key from the
 * Worker environment are used; nothing is logged here (callers log only the
 * safe error code and elapsed time).
 */
export async function chatCompletion(
  config: AiEndpointConfig,
  messages: AiChatMessage[],
  options: { timeoutMs?: number } = {},
): Promise<AiCompletionResult> {
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${config.apiKey}`,
        "user-agent": PUBLIC_BOT_UA,
      },
      body: JSON.stringify({ model: config.model, messages }),
      signal: AbortSignal.timeout(options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new OperationError("The AI endpoint timed out or could not be reached", "upstream_timeout", true);
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError("The AI endpoint rejected the configured API key", "ai_unauthorized", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new OperationError(
      `The AI endpoint returned HTTP ${response.status}`,
      "upstream_http_error",
      response.status === 429 || response.status >= 500,
    );
  }
  let raw: string;
  try {
    raw = await readTextBounded(response, AI_RESPONSE_MAX_BYTES);
  } catch (error) {
    if (error instanceof OperationError && error.code === "invalid_resolver_response") throw error;
    throw new OperationError("The AI response could not be read", "upstream_timeout", true);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new OperationError("The AI endpoint returned invalid JSON", "invalid_resolver_response", false);
  }
  const content = extractAnswer(payload);
  if (!content) throw new OperationError("The AI endpoint returned an empty answer", "invalid_resolver_response", false);
  return { content, elapsedMs: Date.now() - started, status: response.status };
}

function extractAnswer(payload: unknown): string {
  if (!isObject(payload) || !Array.isArray(payload.choices)) return "";
  const first: unknown = payload.choices[0];
  if (!isObject(first) || !isObject(first.message)) return "";
  const content = first.message.content;
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    text = content.map((part) => (isObject(part) && typeof part.text === "string" ? part.text : "")).join("");
  }
  return truncateAnswer(text.trim());
}

/** Plain Telegram text: cap the answer length using code points so emoji are never split. */
export function truncateAnswer(text: string): string {
  const chars = Array.from(text);
  return chars.length <= AI_MAX_RESPONSE_CHARS ? text : `${chars.slice(0, AI_MAX_RESPONSE_CHARS).join("")}...`;
}

/** Base64 of raw bytes, encoded in chunks so large images never overflow argument limits. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const size = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += size) {
    const slice = bytes.subarray(offset, Math.min(offset + size, bytes.length));
    chunks.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(chunks.join(""));
}
