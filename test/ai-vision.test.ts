import { beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { runtimeConfig } from "../src/config.ts";
import { handleAiJob } from "../src/ai/chat.ts";
import { decodeCarrier, encodeCarrier, extractCarrier } from "../src/ai/chain.ts";
import {
  AI_IMAGE_MAX_BYTES,
  AI_MAX_IMAGES,
  collectImageFileIds,
  imageFileIdsFromMessage,
  loadAiImages,
  pickDocumentFileId,
  pickPhotoFileId,
  sanitizeImageFileIds,
  sniffImageMime,
  solidColorPngDataUrl,
  userContentWithImages,
} from "../src/ai/vision.ts";
import type { TelegramMessage } from "../src/links.ts";
import type { AiJob } from "../src/types.ts";
import { network } from "./network.ts";
import { resetQueueMock, testEnv } from "./test-env.ts";

const TOKEN = "test-bot-token-not-a-real-token";
const API_URL = "https://ai.example.test/v1/chat/completions";
const GETFILE_URL = `https://api.telegram.org/bot${TOKEN}/getFile`;
const EDIT_URL = `https://api.telegram.org/bot${TOKEN}/editMessageText`;
const FILE_URL = `https://api.telegram.org/file/bot${TOKEN}/photos/file_1.jpg`;

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);

const PHOTO = [
  { file_id: "small-file-id-0001", width: 90, height: 90, file_size: 2_000 },
  { file_id: "medium-file-id-0002", width: 800, height: 600, file_size: 80_000 },
  { file_id: "large-file-id-0003", width: 1280, height: 960, file_size: 300_000 },
];

function chatMessage(overrides: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 500,
    date: 1_767_000_000,
    chat: { id: -1001234567890, type: "supergroup" },
    from: { id: 987654321, is_bot: false, first_name: "An" },
    ...overrides,
  };
}

function aiJob(overrides: Partial<AiJob> = {}): AiJob {
  return {
    kind: "ai",
    id: "ai-vision-1",
    chatId: "-1001234567890",
    threadId: 42,
    messageId: 555,
    updateId: 1,
    loadingMessageId: 777,
    prompt: "Mô tả ảnh này",
    senderName: "An",
    ...overrides,
  };
}

beforeEach(() => {
  resetQueueMock();
});

describe("AI vision image selection", () => {
  it("picks the highest-resolution photo size that fits the per-image byte budget", () => {
    expect(pickPhotoFileId(PHOTO)).toBe("large-file-id-0003");
    expect(pickPhotoFileId([
      ...PHOTO,
      { file_id: "huge-file-id-0004", width: 2560, height: 1920, file_size: 2_500_000 },
    ])).toBe("large-file-id-0003");
    // Sizes without file_size are allowed; the download enforces the hard cap.
    expect(pickPhotoFileId([{ file_id: "unknown-size-0005", width: 1280, height: 960 }])).toBe("unknown-size-0005");
    // When every declared size is too large, the smallest one is used.
    expect(pickPhotoFileId([
      { file_id: "too-large-0006", width: 2000, height: 2000, file_size: AI_IMAGE_MAX_BYTES + 1 },
      { file_id: "too-large-0007", width: 300, height: 300, file_size: AI_IMAGE_MAX_BYTES + 10 },
    ])).toBe("too-large-0007");
    expect(pickPhotoFileId([])).toBeUndefined();
    expect(pickPhotoFileId(undefined)).toBeUndefined();
    expect(pickPhotoFileId([{ file_id: "", width: 10, height: 10 }])).toBeUndefined();
  });

  it("accepts image documents only (and only within the byte budget)", () => {
    expect(pickDocumentFileId({ file_id: "doc-file-id-1234", mime_type: "image/png", file_size: 5_000 })).toBe("doc-file-id-1234");
    expect(pickDocumentFileId({ file_id: "doc-file-id-1234", mime_type: "IMAGE/WEBP" })).toBe("doc-file-id-1234");
    expect(pickDocumentFileId({ file_id: "doc-file-id-1234", mime_type: "application/pdf" })).toBeUndefined();
    expect(pickDocumentFileId({ file_id: "doc-file-id-1234", mime_type: "image/png", file_size: AI_IMAGE_MAX_BYTES + 1 })).toBeUndefined();
    expect(pickDocumentFileId({ mime_type: "image/png" })).toBeUndefined();
    expect(pickDocumentFileId(undefined)).toBeUndefined();
  });

  it("collects images from the message and the replied-to message (users or bots), ignoring other media", () => {
    const withPhoto = chatMessage({ photo: PHOTO });
    expect(imageFileIdsFromMessage(withPhoto)).toEqual(["large-file-id-0003"]);

    const withReplyPhoto = chatMessage({
      photo: PHOTO,
      reply_to_message: chatMessage({
        message_id: 601,
        from: { id: 555, is_bot: false },
        photo: [{ file_id: "reply-photo-file-id", width: 640, height: 480, file_size: 50_000 }],
      }),
    });
    expect(collectImageFileIds(withReplyPhoto)).toEqual(["large-file-id-0003", "reply-photo-file-id"]);

    // Reply to another bot's message carrying an image document, without a photo in the request.
    const replyDoc = chatMessage({
      reply_to_message: chatMessage({
        message_id: 602,
        from: { id: 999, is_bot: true },
        document: { file_id: "image-doc-file-id-01", mime_type: "image/jpeg", file_size: 20_000 },
      }),
    });
    expect(collectImageFileIds(replyDoc)).toEqual(["image-doc-file-id-01"]);

    // Same file id on both messages is included once.
    const duplicate = chatMessage({
      photo: [{ file_id: "same-file-id-00001", width: 800, height: 600 }],
      reply_to_message: chatMessage({
        message_id: 603,
        from: { id: 999, is_bot: true },
        photo: [{ file_id: "same-file-id-00001", width: 1280, height: 960 }],
      }),
    });
    expect(collectImageFileIds(duplicate)).toEqual(["same-file-id-00001"]);

    // Stickers, videos, non-image documents and plain text carry no readable image.
    expect(imageFileIdsFromMessage(chatMessage({ sticker: { file_id: "sticker-id" } }))).toEqual([]);
    expect(imageFileIdsFromMessage(chatMessage({ video: { file_id: "video-id" } }))).toEqual([]);
    expect(imageFileIdsFromMessage(chatMessage({ document: { file_id: "pdf-file-id-0001", mime_type: "application/pdf" } }))).toEqual([]);
    expect(imageFileIdsFromMessage(chatMessage({ text: "chỉ có chữ" }))).toEqual([]);
  });

  it("sanitizes queued file ids, deduplicates and caps the count", () => {
    expect(sanitizeImageFileIds(["good-file-id-0001", "good-file-id-0001", 42, "bad id", "another-file-id-02"]))
      .toEqual(["good-file-id-0001", "another-file-id-02"]);
    expect(sanitizeImageFileIds("not-an-array")).toEqual([]);
    expect(sanitizeImageFileIds(Array.from({ length: AI_MAX_IMAGES + 2 }, (_, index) => `valid-file-id-0${index}`)))
      .toHaveLength(AI_MAX_IMAGES);
  });

  it("sniffs image MIME types from magic bytes", () => {
    expect(sniffImageMime(JPEG)).toBe("image/jpeg");
    expect(sniffImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("image/gif");
    expect(sniffImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffImageMime(new TextEncoder().encode("hello world"))).toBeNull();
  });

  it("wraps images into OpenAI-compatible content parts", () => {
    const image = { mimeType: "image/jpeg", dataUrl: "data:image/jpeg;base64,AAAA", bytes: 3 };
    expect(userContentWithImages("hello", [])).toBe("hello");
    expect(userContentWithImages("hello", [image])).toEqual([
      { type: "text", text: "hello" },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
    ]);
  });

  it("builds a valid PNG data URL for the diagnostic vision probe", async () => {
    const dataUrl = await solidColorPngDataUrl(96, 96, [220, 40, 40]);
    expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    const binary = atob(dataUrl.slice("data:image/png;base64,".length));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("IHDR");
    expect(text).toContain("IDAT");
    expect(text).toContain("IEND");
  });
});

describe("AI vision downloads", () => {
  it("loads a Telegram photo through getFile and the tokenised file URL into a data URL", async () => {
    let getFilePayload: Record<string, unknown> = {};
    network.use(
      http.post(GETFILE_URL, async ({ request }) => {
        getFilePayload = await request.json() as Record<string, unknown>;
        return HttpResponse.json({ ok: true, result: { file_id: "large-file-id-0003", file_path: "photos/file_1.jpg", file_size: JPEG.length } });
      }),
      http.get(FILE_URL, () => new HttpResponse(JPEG, { status: 200, headers: { "content-type": "application/octet-stream" } })),
    );
    const images = await loadAiImages(TOKEN, ["large-file-id-0003"]);
    expect(getFilePayload).toEqual({ file_id: "large-file-id-0003" });
    expect(images).toHaveLength(1);
    expect(images[0]!.mimeType).toBe("image/jpeg");
    expect(images[0]!.bytes).toBe(JPEG.length);
    const expected = btoa(String.fromCharCode(...JPEG));
    expect(images[0]!.dataUrl).toBe(`data:image/jpeg;base64,${expected}`);
  });

  it("skips images when getFile fails, the download fails, the content is not an image or it is too large", async () => {
    network.use(
      http.post(GETFILE_URL, async ({ request }) => {
        const fileId = (await request.json() as { file_id: string }).file_id;
        if (fileId === "getfile-error-0001") return new HttpResponse(null, { status: 400 });
        if (fileId === "too-large-declared") return HttpResponse.json({ ok: true, result: { file_path: "photos/big.jpg", file_size: AI_IMAGE_MAX_BYTES + 1 } });
        if (fileId === "download-error-001") return HttpResponse.json({ ok: true, result: { file_path: "photos/missing.jpg", file_size: 100 } });
        if (fileId === "not-an-image-00001") return HttpResponse.json({ ok: true, result: { file_path: "docs/file.txt", file_size: 11 } });
        return HttpResponse.json({ ok: true, result: { file_path: "photos/wrong.jpg", file_size: 100 } });
      }),
      http.get(`https://api.telegram.org/file/bot${TOKEN}/photos/missing.jpg`, () => new HttpResponse(null, { status: 500 })),
      http.get(`https://api.telegram.org/file/bot${TOKEN}/docs/file.txt`, () => new HttpResponse("hello world", { status: 200 })),
      http.get(`https://api.telegram.org/file/bot${TOKEN}/photos/wrong.jpg`, () => new HttpResponse(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), { status: 200 })),
    );
    expect(await loadAiImages(TOKEN, [
      "getfile-error-0001",
      "too-large-declared",
      "download-error-001",
      "not-an-image-00001",
      "wrong-bytes-000001",
    ])).toEqual([]);
  });

  it("rejects a file_path that tries to escape the Telegram file endpoint", async () => {
    let downloads = 0;
    network.use(
      http.post(GETFILE_URL, () => HttpResponse.json({ ok: true, result: { file_path: "../botToken/photos/x.jpg", file_size: 100 } })),
      http.get(`https://api.telegram.org/file/bot${TOKEN}/../botToken/photos/x.jpg`, () => { downloads++; return HttpResponse.json({ ok: true }); }),
    );
    expect(await loadAiImages(TOKEN, ["path-escape-000001"])).toEqual([]);
    expect(downloads).toBe(0);
  });
});

describe("AI vision in the queue consumer", () => {
  it("sends attached images as inline data URLs and never leaks the bot token or Telegram file URL to the AI endpoint", async () => {
    let aiRequest: Record<string, any> = {};
    let edited: Record<string, any> = {};
    network.use(
      http.post(GETFILE_URL, () => HttpResponse.json({ ok: true, result: { file_id: "large-file-id-0003", file_path: "photos/file_1.jpg", file_size: JPEG.length } })),
      http.get(FILE_URL, () => new HttpResponse(JPEG, { status: 200, headers: { "content-type": "image/jpeg" } })),
      http.post(API_URL, async ({ request }) => {
        aiRequest = await request.json() as Record<string, any>;
        return HttpResponse.json({ choices: [{ message: { content: "Đây là ảnh JPEG." } }] });
      }),
      http.post(EDIT_URL, async ({ request }) => {
        edited = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob({ imageFileIds: ["large-file-id-0003"] }));
    const messages = aiRequest.messages as { role: string; content: unknown }[];
    expect(messages.map((item) => item.role)).toEqual(["system", "user"]);
    const content = messages[1]!.content as { type: string; text?: string; image_url?: { url: string } }[];
    expect(Array.isArray(content)).toBe(true);
    expect(content[0]).toEqual({ type: "text", text: "[An] Mô tả ảnh này" });
    expect(content[1]!.type).toBe("image_url");
    expect(content[1]!.image_url!.url).toBe(`data:image/jpeg;base64,${btoa(String.fromCharCode(...JPEG))}`);
    const serialized = JSON.stringify(aiRequest);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain("api.telegram.org");
    // The hidden chain still stores text only.
    const { clean, carrier } = extractCarrier(String(edited.rich_message.markdown));
    expect(clean).toBe("Đây là ảnh JPEG.");
    expect(await decodeCarrier(carrier)).toEqual([["Mô tả ảnh này", "Đây là ảnh JPEG."]]);
  });

  it("continues a chain conversation while attaching the new image to the current user turn", async () => {
    const history = await encodeCarrier([["Hôm nay thế nào?", "Hôm nay nắng."]]);
    let aiRequest: Record<string, any> = {};
    network.use(
      http.post(GETFILE_URL, () => HttpResponse.json({ ok: true, result: { file_path: "photos/file_1.jpg", file_size: JPEG.length } })),
      http.get(FILE_URL, () => new HttpResponse(JPEG, { status: 200 })),
      http.post(API_URL, async ({ request }) => {
        aiRequest = await request.json() as Record<string, any>;
        return HttpResponse.json({ choices: [{ message: { content: "Ảnh này có nắng." } }] });
      }),
      http.post(EDIT_URL, () => HttpResponse.json({ ok: true, result: { message_id: 777 } })),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob({
      prompt: "Ảnh này thế nào?",
      historyCarrier: history,
      imageFileIds: ["large-file-id-0003"],
    }));
    const messages = aiRequest.messages as { role: string; content: unknown }[];
    expect(messages.map((item) => item.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(messages[1]!.content).toBe("Hôm nay thế nào?");
    const last = messages[3]!.content as { type: string }[];
    expect(Array.isArray(last)).toBe(true);
    expect(last[0]).toEqual({ type: "text", text: "[An] Ảnh này thế nào?" });
    expect(last[1]!.type).toBe("image_url");
  });

  it("falls back to text-only (with a note) when the attached image cannot be loaded", async () => {
    let aiRequest: Record<string, any> = {};
    network.use(
      http.post(GETFILE_URL, () => new HttpResponse(null, { status: 400 })),
      http.post(API_URL, async ({ request }) => {
        aiRequest = await request.json() as Record<string, any>;
        return HttpResponse.json({ choices: [{ message: { content: "Không thấy ảnh." } }] });
      }),
      http.post(EDIT_URL, () => HttpResponse.json({ ok: true, result: { message_id: 777 } })),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob({ imageFileIds: ["getfile-error-0001"] }));
    const last = (aiRequest.messages as { role: string; content: unknown }[]).at(-1)!;
    expect(typeof last.content).toBe("string");
    expect(last.content).toContain("[An] Mô tả ảnh này");
    expect(last.content).toContain("could not be loaded");
  });

  it("ignores malformed imageFileIds in the queued job", async () => {
    let aiRequest: Record<string, any> = {};
    let getFileCalls = 0;
    network.use(
      http.post(GETFILE_URL, () => { getFileCalls++; return HttpResponse.json({ ok: true, result: {} }); }),
      http.post(API_URL, async ({ request }) => {
        aiRequest = await request.json() as Record<string, any>;
        return HttpResponse.json({ choices: [{ message: { content: "Chỉ có chữ." } }] });
      }),
      http.post(EDIT_URL, () => HttpResponse.json({ ok: true, result: { message_id: 777 } })),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob({ imageFileIds: ["bad id", "", "short"] }));
    expect(getFileCalls).toBe(0);
    const last = (aiRequest.messages as { role: string; content: unknown }[]).at(-1)!;
    expect(last.content).toBe("[An] Mô tả ảnh này");
  });
});
