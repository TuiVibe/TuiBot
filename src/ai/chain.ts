// Hidden conversation-chain carrier for AI answers (no KV/D1 storage).
//
// Every AI answer ends with an invisible run of zero-width
// characters that encodes the whole conversation chain up to that answer:
//   JSON {"v":1,"t":[[question, answer], ...]}
//   -> UTF-8 -> deflate-raw -> base64url -> ASCII "tub1:<b64>"
//   -> 2 bits per zero-width character over a 4-symbol alphabet.
//
// Size budget: a Telegram rich message holds at most 32 768 characters of
// text. Visible answers are capped at 3 800 characters, so the carrier may
// use up to 28 000 zero-width characters (3 800 + 2 + 28 000 = 31 802).
//
// When a user replies to (or quotes) a bot answer, the webhook pulls that raw
// carrier out of `reply_to_message`, the Queue consumer decodes it and rebuilds
// the multi-turn context. The carrier is NOT encryption: anyone in the chat can
// decode it, it only carries text already shown in the chat.

export type ChainTurn = [string, string];

export const AI_CHAIN_VERSION = 1;
export const AI_CHAIN_PREFIX = "tub1:";
export const AI_CHAIN_MAX_TURNS = 20;
export const AI_CHAIN_TURN_QUESTION_CHARS = 1_000;
export const AI_CHAIN_TURN_ANSWER_CHARS = 2_000;
export const AI_CHAIN_MAX_PAYLOAD_CHARS = 24_000;
export const AI_CHAIN_MAX_CARRIER_CHARS = 28_000;
export const AI_CHAIN_MAX_BASE64_CHARS = 6_940;
export const AI_CHAIN_MAX_COMPRESSED_BYTES = 5_200;
export const AI_CHAIN_MAX_INFLATED_BYTES = 75_000;
export const AI_PLAIN_TEXT_LIMIT = 4_096;
export const AI_PLAIN_MIN_VISIBLE = 800;

// 4-symbol alphabet, 2 bits per character. U+FEFF is deliberately excluded:
// String.prototype.trim() strips it, which would corrupt the carrier. U+200B,
// U+200C, U+200D and U+2060 survive trim() and are invisible in Telegram.
export const ZERO_WIDTH_CHARS = ["\u200B", "\u200C", "\u200D", "\u2060"] as const;
export const ZERO_WIDTH_RUN = /[\u200B\u200C\u200D\u2060]+/g;
const ZERO_WIDTH_STRIP = /[\u200B\u200C\u200D\u2060\uFEFF]/g;

const ZERO_WIDTH_INDEX = new Map<string, number>(ZERO_WIDTH_CHARS.map((char, index) => [char, index]));

export function stripZeroWidth(text: string): string {
  return text.replace(ZERO_WIDTH_STRIP, "");
}

function clip(value: string, max: number): string {
  const chars = Array.from(value);
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function charCount(value: string): number {
  return Array.from(value).length;
}

/** Longest run of zero-width carrier characters in `rawText`. */
function longestZeroWidthRun(rawText: string | undefined): string {
  if (!rawText) return "";
  let longest = "";
  for (const match of rawText.matchAll(ZERO_WIDTH_RUN)) {
    if (match[0].length > longest.length) longest = match[0];
  }
  return longest;
}

/** Only runs that could be an encoded carrier (whole 4-char groups, long enough for the prefix) count. */
function isPlausibleCarrier(run: string): boolean {
  return run.length >= 16 && run.length % 4 === 0 && run.length <= AI_CHAIN_MAX_CARRIER_CHARS;
}

/** Pull the raw carrier out of a message body and return the visible text without zero-width characters. */
export function extractCarrier(rawText: string | undefined): { carrier: string | undefined; clean: string } {
  const carrier = longestZeroWidthRun(rawText);
  const clean = stripZeroWidth(rawText ?? "").trim();
  return {
    carrier: isPlausibleCarrier(carrier) ? carrier : undefined,
    clean,
  };
}

export function carrierSummary(rawText: string | undefined): { present: boolean; chars: number } {
  const run = longestZeroWidthRun(rawText);
  return { present: isPlausibleCarrier(run), chars: run.length };
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writing = (async () => {
    try {
      await writer.write(bytes);
      await writer.close();
    } catch {
      // Surface failures through the readable side below.
    }
  })();
  const buffer = await new Response(stream.readable).arrayBuffer();
  await writing;
  return new Uint8Array(buffer);
}

/** Inflate with a hard output cap so a hostile carrier cannot blow up memory. */
async function inflateRawBounded(bytes: Uint8Array, maxBytes: number): Promise<string | null> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writing = (async () => {
    try {
      await writer.write(bytes);
      await writer.close();
    } catch {
      // Invalid stream: the reader will report done or throw.
    }
  })();
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    await writing;
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(merged);
  } catch {
    return null;
  }
}

/** Encode conversation turns into the invisible carrier string ("" when it cannot fit). */
export async function encodeCarrier(turns: readonly ChainTurn[]): Promise<string> {
  if (!turns.length || turns.length > AI_CHAIN_MAX_TURNS) return "";
  const payload = JSON.stringify({ v: AI_CHAIN_VERSION, t: turns });
  if (charCount(payload) > AI_CHAIN_MAX_PAYLOAD_CHARS) return "";
  try {
    const compressed = await deflateRaw(new TextEncoder().encode(payload));
    if (compressed.length > AI_CHAIN_MAX_COMPRESSED_BYTES) return "";
    const ascii = `${AI_CHAIN_PREFIX}${bytesToBase64Url(compressed)}`;
    if (ascii.length > AI_CHAIN_MAX_BASE64_CHARS + AI_CHAIN_PREFIX.length) return "";
    const carrierChars = ascii.length * 4;
    if (carrierChars > AI_CHAIN_MAX_CARRIER_CHARS) return "";
    let carrier = "";
    for (let index = 0; index < ascii.length; index++) {
      const byte = ascii.charCodeAt(index);
      carrier += ZERO_WIDTH_CHARS[(byte >> 6) & 3]! + ZERO_WIDTH_CHARS[(byte >> 4) & 3]! + ZERO_WIDTH_CHARS[(byte >> 2) & 3]! + ZERO_WIDTH_CHARS[byte & 3]!;
    }
    return carrier;
  } catch {
    return "";
  }
}

function validateTurns(value: unknown): ChainTurn[] | null {
  if (!Array.isArray(value) || !value.length || value.length > AI_CHAIN_MAX_TURNS) return null;
  const turns: ChainTurn[] = [];
  let total = 0;
  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [question, answer] = item as unknown[];
    if (typeof question !== "string" || typeof answer !== "string") return null;
    const cleanQuestion = stripZeroWidth(question).trim();
    const cleanAnswer = stripZeroWidth(answer).trim();
    if (!cleanQuestion || !cleanAnswer) return null;
    if (charCount(cleanQuestion) > AI_CHAIN_TURN_QUESTION_CHARS || charCount(cleanAnswer) > AI_CHAIN_TURN_ANSWER_CHARS) return null;
    total += charCount(cleanQuestion) + charCount(cleanAnswer);
    if (total > AI_CHAIN_MAX_PAYLOAD_CHARS) return null;
    turns.push([cleanQuestion, cleanAnswer]);
  }
  return turns;
}

/** Decode a raw carrier back into turns; any parse/limit/format problem returns null. */
export async function decodeCarrier(raw: string | undefined): Promise<ChainTurn[] | null> {
  const run = longestZeroWidthRun(raw);
  if (!run || run.length > AI_CHAIN_MAX_CARRIER_CHARS || run.length % 4 !== 0) return null;
  const bytes = new Uint8Array(run.length / 4);
  for (let offset = 0, index = 0; offset < run.length; offset += 4, index++) {
    const a = ZERO_WIDTH_INDEX.get(run[offset]!);
    const b = ZERO_WIDTH_INDEX.get(run[offset + 1]!);
    const c = ZERO_WIDTH_INDEX.get(run[offset + 2]!);
    const d = ZERO_WIDTH_INDEX.get(run[offset + 3]!);
    if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
    bytes[index] = (a << 6) | (b << 4) | (c << 2) | d;
  }
  let ascii = "";
  for (const byte of bytes) ascii += String.fromCharCode(byte);
  if (!ascii.startsWith(AI_CHAIN_PREFIX)) return null;
  const base64 = ascii.slice(AI_CHAIN_PREFIX.length);
  if (!base64 || base64.length > AI_CHAIN_MAX_BASE64_CHARS) return null;
  const compressed = base64UrlToBytes(base64);
  if (!compressed || !compressed.length || compressed.length > AI_CHAIN_MAX_COMPRESSED_BYTES) return null;
  const json = await inflateRawBounded(compressed, AI_CHAIN_MAX_INFLATED_BYTES);
  if (!json) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as { v?: unknown; t?: unknown };
  if (record.v !== AI_CHAIN_VERSION) return null;
  return validateTurns(record.t);
}

function normalizeStoredTurns(turns: readonly ChainTurn[]): ChainTurn[] {
  const cleaned: ChainTurn[] = [];
  for (const [question, answer] of turns) {
    const cleanQuestion = clip(stripZeroWidth(question).trim(), AI_CHAIN_TURN_QUESTION_CHARS);
    const cleanAnswer = clip(stripZeroWidth(answer).trim(), AI_CHAIN_TURN_ANSWER_CHARS);
    if (cleanQuestion && cleanAnswer) cleaned.push([cleanQuestion, cleanAnswer]);
  }
  return cleaned.slice(-AI_CHAIN_MAX_TURNS);
}

/**
 * Fit conversation turns into the carrier budget: keep at most 20 newest
 * pairs, drop the oldest pair when payload/carrier limits are exceeded, and
 * shrink the last pair as a last resort (e.g. CJK text compresses poorly).
 * Returns an empty carrier when even the shrunken pair cannot fit.
 */
export async function fitChain(turns: readonly ChainTurn[]): Promise<{ turns: ChainTurn[]; carrier: string }> {
  let chain = normalizeStoredTurns(turns);
  while (chain.length) {
    const carrier = await encodeCarrier(chain);
    if (carrier) return { turns: chain, carrier };
    if (chain.length > 1) {
      chain = chain.slice(1);
      continue;
    }
    const [question, answer] = chain[0]!;
    const shrinkSteps: [number, number][] = [[500, 1_500], [500, 1_000], [500, 500], [300, 300], [150, 150]];
    let shrunk: ChainTurn | null = null;
    for (const [questionLimit, answerLimit] of shrinkSteps) {
      const candidate: ChainTurn = [clip(question, Math.min(questionLimit, AI_CHAIN_TURN_QUESTION_CHARS)), clip(answer, Math.min(answerLimit, AI_CHAIN_TURN_ANSWER_CHARS))];
      if (candidate[0] === question && candidate[1] === answer) continue;
      if (await encodeCarrier([candidate])) {
        shrunk = candidate;
        break;
      }
    }
    if (shrunk) {
      const carrier = await encodeCarrier([shrunk]);
      return { turns: [shrunk], carrier };
    }
    return { turns: [], carrier: "" };
  }
  return { turns: [], carrier: "" };
}

/** Append the invisible carrier after the visible answer (never joins it to visible text). */
export function appendCarrier(markdown: string, carrier: string): string {
  if (!carrier) return markdown;
  return markdown ? `${markdown}\n\n${carrier}` : carrier;
}

/**
 * Fit visible text plus carrier into Telegram's 4 096-character plain-text
 * limit: keep the carrier when it fits, trim visible text down to a minimum of
 * 800 characters, otherwise drop the carrier.
 */
export function fitPlainText(visible: string, carrier: string): string {
  const visibleChars = Array.from(visible);
  if (!carrier) return visibleChars.slice(0, AI_PLAIN_TEXT_LIMIT).join("");
  const budgetForVisible = AI_PLAIN_TEXT_LIMIT - 2 - carrier.length;
  if (budgetForVisible >= AI_PLAIN_MIN_VISIBLE) {
    if (visibleChars.length <= budgetForVisible) return `${visible}\n\n${carrier}`;
    return `${visibleChars.slice(0, budgetForVisible).join("")}\n\n${carrier}`;
  }
  return visibleChars.slice(0, AI_PLAIN_TEXT_LIMIT).join("");
}
