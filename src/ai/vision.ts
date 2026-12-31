// AI vision support: pick image attachments from a Telegram message (the
// message itself or the message being replied to), then download them inside
// the Queue consumer through the Bot API `getFile` endpoint and hand them to
// the AI endpoint as inline base64 data URLs.
//
// The Telegram download URL embeds the bot token, so it never leaves the
// Worker: only `data:<mime>;base64,...` strings are sent to the AI endpoint.

import type { TelegramDocument, TelegramMessage, TelegramPhotoSize } from "../links.ts";
import { mapLimit } from "../lib/concurrency.ts";
import { OperationError, readBytesBounded } from "../lib/util.ts";
import { telegramJson } from "../telegram/client.ts";
import { bytesToBase64, type AiContentPart } from "./ai-client.ts";

export const AI_MAX_IMAGES = 4;
export const AI_IMAGE_MAX_BYTES = 1_000_000;
export const AI_IMAGE_TOTAL_BYTES = 1_500_000;
const AI_IMAGE_GETFILE_TIMEOUT_MS = 10_000;
const AI_IMAGE_DOWNLOAD_TIMEOUT_MS = 15_000;

export const AI_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const TELEGRAM_FILE_PATH = /^[A-Za-z0-9_\-./]{1,512}$/;
const TELEGRAM_FILE_ID = /^[A-Za-z0-9_\-=]{8,512}$/;

interface PhotoCandidate {
  fileId: string;
  pixels: number;
  fileSize: number | null;
}

function photoCandidates(photo: TelegramPhotoSize[] | undefined): PhotoCandidate[] {
  const candidates: PhotoCandidate[] = [];
  for (const size of Array.isArray(photo) ? photo : []) {
    if (!size || typeof size.file_id !== "string" || !size.file_id) continue;
    const width = Number.isFinite(size.width) ? Number(size.width) : 0;
    const height = Number.isFinite(size.height) ? Number(size.height) : 0;
    const fileSize = Number.isFinite(size.file_size) ? Number(size.file_size) : null;
    candidates.push({ fileId: size.file_id, pixels: width * height, fileSize });
  }
  return candidates.sort((a, b) => b.pixels - a.pixels || (b.fileSize ?? 0) - (a.fileSize ?? 0));
}

/**
 * Best Telegram photo size for vision: the highest resolution whose declared
 * size fits the per-image budget, falling back to the smallest size when every
 * declared size is larger (Telegram sizes are ascending).
 */
export function pickPhotoFileId(photo: TelegramPhotoSize[] | undefined): string | undefined {
  const candidates = photoCandidates(photo);
  if (!candidates.length) return undefined;
  const fitting = candidates.find((candidate) => candidate.fileSize === null || candidate.fileSize <= AI_IMAGE_MAX_BYTES);
  return (fitting ?? candidates[candidates.length - 1])?.fileId;
}

/** An image document (photo sent "as file"): only image MIME types within the budget are read. */
export function pickDocumentFileId(document: TelegramDocument | undefined): string | undefined {
  if (!document || typeof document.file_id !== "string" || !document.file_id) return undefined;
  if (!AI_IMAGE_MIME_TYPES.has((document.mime_type || "").toLowerCase())) return undefined;
  if (typeof document.file_size === "number" && document.file_size > AI_IMAGE_MAX_BYTES) return undefined;
  return document.file_id;
}

/** File ids of the image(s) carried by a single Telegram message (photo or image document). */
export function imageFileIdsFromMessage(message: TelegramMessage): string[] {
  const ids: string[] = [];
  const photo = pickPhotoFileId(message.photo);
  if (photo) ids.push(photo);
  // A photo message carries its `photo` sizes; image documents are separate.
  const document = message.photo?.length ? undefined : pickDocumentFileId(message.document);
  if (document && document !== photo) ids.push(document);
  return ids;
}

/**
 * Image file ids to read for an AI request: the current message's image plus
 * the replied-to message's image (another user or another bot), deduplicated
 * and capped. Runs in the webhook without any network call.
 */
export function collectImageFileIds(message: TelegramMessage): string[] {
  const ids: string[] = [];
  const add = (id: string): void => {
    if (id && !ids.includes(id) && ids.length < AI_MAX_IMAGES) ids.push(id);
  };
  for (const id of imageFileIdsFromMessage(message)) add(id);
  if (message.reply_to_message) {
    for (const id of imageFileIdsFromMessage(message.reply_to_message)) add(id);
  }
  return ids;
}

/** Validate image file ids coming from a queued job (untrusted JSON). */
export function sanitizeImageFileIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !TELEGRAM_FILE_ID.test(item) || ids.includes(item)) continue;
    ids.push(item);
    if (ids.length >= AI_MAX_IMAGES) break;
  }
  return ids;
}

/** Image MIME from the file's magic bytes (Telegram headers are not trusted). */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes.length >= 4 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  if (
    bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

export interface LoadedAiImage {
  mimeType: string;
  dataUrl: string;
  bytes: number;
}

interface TelegramFile {
  file_path?: string;
  file_size?: number;
}

async function loadImage(token: string, fileId: string): Promise<LoadedAiImage | null> {
  let filePath = "";
  try {
    const files = await telegramJson(token, "getFile", { file_id: fileId }, {
      attempts: 1,
      timeoutMs: AI_IMAGE_GETFILE_TIMEOUT_MS,
    }) as unknown as TelegramFile[];
    const file = files[0];
    if (typeof file?.file_size === "number" && file.file_size > AI_IMAGE_MAX_BYTES) {
      console.error("AI image skipped", "image_too_large");
      return null;
    }
    filePath = typeof file?.file_path === "string" ? file.file_path : "";
  } catch (error) {
    console.error("AI image getFile failed", error instanceof OperationError ? error.code : "getfile_failed");
    return null;
  }
  if (!filePath || filePath.includes("..") || !TELEGRAM_FILE_PATH.test(filePath)) {
    console.error("AI image skipped", "image_path_invalid");
    return null;
  }
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/file/bot${token}/${filePath}`, {
      method: "GET",
      headers: { accept: "image/*" },
      signal: AbortSignal.timeout(AI_IMAGE_DOWNLOAD_TIMEOUT_MS),
    });
  } catch {
    console.error("AI image download failed", "upstream_timeout");
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    console.error("AI image download failed", `http_${response.status}`);
    return null;
  }
  let bytes: Uint8Array;
  try {
    bytes = await readBytesBounded(response, AI_IMAGE_MAX_BYTES);
  } catch (error) {
    console.error("AI image skipped", error instanceof OperationError ? error.code : "image_read_failed");
    return null;
  }
  const mimeType = bytes.length ? sniffImageMime(bytes) : null;
  if (!mimeType) {
    console.error("AI image skipped", "image_type_unsupported");
    return null;
  }
  return { mimeType, dataUrl: `data:${mimeType};base64,${bytesToBase64(bytes)}`, bytes: bytes.length };
}

/**
 * Queue consumer: download images through the Bot API (getFile + file URL) and
 * return them inline for the AI request. Failures skip the image instead of
 * failing the whole reply; the per-image and total byte budgets are enforced.
 */
export async function loadAiImages(token: string, fileIds: readonly string[]): Promise<LoadedAiImage[]> {
  const ids = fileIds.slice(0, AI_MAX_IMAGES);
  if (!ids.length) return [];
  const loaded = await mapLimit(ids, 4, (fileId) => loadImage(token, fileId));
  const images: LoadedAiImage[] = [];
  let total = 0;
  for (const image of loaded) {
    if (!image || total + image.bytes > AI_IMAGE_TOTAL_BYTES) continue;
    total += image.bytes;
    images.push(image);
  }
  return images;
}

/** OpenAI-compatible content parts for a text turn plus its inline images. */
export function userContentWithImages(text: string, images: readonly LoadedAiImage[]): string | AiContentPart[] {
  if (!images.length) return text;
  return [
    { type: "text", text },
    ...images.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } })),
  ];
}

// --- Diagnostic-only solid-colour PNG generator (used by /diag/ai visionCheck) ---

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let crcTable: Uint32Array | undefined;

function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

async function deflateZlib(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate");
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

/** A tiny solid-colour PNG as a data URL, for the /diag/ai vision probe. */
export async function solidColorPngDataUrl(width: number, height: number, rgb: readonly [number, number, number]): Promise<string> {
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const offset = row + 1 + x * 3;
      raw[offset] = rgb[0];
      raw[offset + 1] = rgb[1];
      raw[offset + 2] = rgb[2];
    }
  }
  const compressed = await deflateZlib(raw);
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const chunks = [PNG_SIGNATURE, pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array(0))];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return `data:image/png;base64,${bytesToBase64(merged)}`;
}
