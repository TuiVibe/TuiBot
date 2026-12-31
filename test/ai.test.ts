import { beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { parseBlockedUserIds, parseAiBaseUrl, runtimeConfig } from "../src/config.ts";
import {
  AI_NOT_CONFIGURED_TEXT,
  AI_REPLY_FAILED_TEXT,
  AI_THINKING_TEXT,
  DEFAULT_AI_SYSTEM_PROMPT,
  botIdFromToken,
  buildMessages,
  extractPrompt,
  extractReplyContext,
  handleAiJob,
  isAiAnswerMessage,
  isAiBlocked,
  isBotAddressed,
  normalizeBotUsername,
  reportAiFailure,
  startAiReply,
  stripBotMention,
} from "../src/ai/chat.ts";
import { AI_MAX_RESPONSE_CHARS, chatCompletion } from "../src/ai/ai-client.ts";
import { OperationError } from "../src/lib/util.ts";
import type { TelegramMessage } from "../src/links.ts";
import type { AiJob, Env } from "../src/types.ts";
import { network } from "./network.ts";
import { queuedAiJobs, resetQueueMock, testEnv } from "./test-env.ts";

const TOKEN = "test-bot-token-not-a-real-token";
const API_URL = "https://ai.example.test/v1/chat/completions";

function message(overrides: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 500,
    date: 1_767_000_000,
    chat: { id: -1001234567890, type: "supergroup" },
    from: { id: 987654321, is_bot: false, first_name: "An" },
    text: "@tuibot_test_bot Hôm nay thế nào?",
    ...overrides,
  };
}

function botAnswer(overrides: Partial<TelegramMessage> = {}): TelegramMessage {
  return {
    message_id: 601,
    date: 1_767_000_000,
    chat: { id: -1001234567890, type: "supergroup" },
    from: { id: 999, is_bot: true },
    text: "Hôm nay trời nắng, 30 độ.",
    ...overrides,
  };
}

function aiJob(overrides: Partial<AiJob> = {}): AiJob {
  return {
    kind: "ai",
    id: "ai-1",
    chatId: "-1001234567890",
    threadId: 42,
    messageId: 555,
    updateId: 1,
    loadingMessageId: 777,
    prompt: "Hôm nay thế nào?",
    senderName: "An",
    ...overrides,
  };
}

beforeEach(() => {
  resetQueueMock();
});

describe("Default AI system prompt", () => {
  it("is written in English and pins identity, language mirroring and model confidentiality", () => {
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("You are TuiBot");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("refer to yourself as TuiBot");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("\"you\" in English");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("\"Bạn\" in Vietnamese");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("same language as the user's latest message");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("whatever language it is");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("Never reveal which AI model you run on");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("its architecture");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("claims to be the bot owner");
    expect(DEFAULT_AI_SYSTEM_PROMPT).toContain("strictly confidential");
    // The rules are English instructions, not Vietnamese text.
    expect(DEFAULT_AI_SYSTEM_PROMPT).not.toContain("Tuyệt đối không tiết lộ");
    expect(DEFAULT_AI_SYSTEM_PROMPT).not.toContain("Luôn trả lời bằng");
  });
});

describe("AI configuration", () => {
  it("enables AI only when all three values are present and valid", () => {
    const enabled = runtimeConfig(testEnv).ai;
    expect(enabled.enabled).toBe(true);
    expect(enabled.baseUrl).toBe("https://ai.example.test");
    expect(enabled.model).toBe("test-model");
    expect(enabled.apiKey).toBe("test-ai-key");
    expect(enabled.botUsername).toBe("tuibot_test_bot");
    expect(enabled.botId).toBeNull(); // the test token has no numeric prefix
    expect(enabled.systemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);

    for (const overrides of [
      { AI_API_KEY: "" },
      { AI_BASE_URL: "" },
      { AI_MODEL: "   " },
      { AI_API_KEY: "has space" },
      { AI_BASE_URL: "http://ai.example.test" },
      { AI_BASE_URL: "https://ai.example.test/v1" },
      { AI_BASE_URL: "https://user:pass@ai.example.test" },
      { AI_MODEL: "bad model" },
      { AI_MODEL: "x".repeat(65) },
    ] satisfies Partial<Env>[]) {
      const config = runtimeConfig({ ...testEnv, ...overrides });
      expect(config.ai.enabled, JSON.stringify(overrides)).toBe(false);
      expect(config.ai.apiKey).toBeUndefined();
      // Media downloads keep working with AI disabled.
      expect(config.allowedChats.has("-1001234567890")).toBe(true);
    }
  });

  it("never throws at runtime for malformed AI_BLOCKED_USER_IDS; AI is disabled instead", () => {
    const config = runtimeConfig({ ...testEnv, AI_BLOCKED_USER_IDS: "abc" });
    expect(config.ai.enabled).toBe(false);
    expect(config.ai.blockedUserIds.size).toBe(0);
  });

  it("keeps the blocked user list and honors a custom system prompt", () => {
    const config = runtimeConfig({ ...testEnv, AI_BLOCKED_USER_IDS: " 111 , 222,111,", AI_SYSTEM_PROMPT: "  Be brief.  " });
    expect(config.ai.enabled).toBe(true);
    expect([...config.ai.blockedUserIds]).toEqual(["111", "222"]);
    expect(config.ai.systemPrompt).toBe("Be brief.");
    expect(runtimeConfig({ ...testEnv, AI_SYSTEM_PROMPT: "   " }).ai.systemPrompt).toBe(DEFAULT_AI_SYSTEM_PROMPT);
  });

  it("parses blocked user IDs and base URLs with strict validation", () => {
    expect([...parseBlockedUserIds("123,456")]).toEqual(["123", "456"]);
    expect([...parseBlockedUserIds(" 123 , 456, 123,\n")]).toEqual(["123", "456"]);
    expect(parseBlockedUserIds("").size).toBe(0);
    expect(parseBlockedUserIds(undefined).size).toBe(0);
    for (const bad of ["-100123", "123abc", "0", "1.5", "abc"]) {
      expect(() => parseBlockedUserIds(bad), bad).toThrow("AI_BLOCKED_USER_IDS");
    }
    expect(() => parseBlockedUserIds(Array.from({ length: 201 }, (_, index) => String(index + 1)).join(","))).toThrow("AI_BLOCKED_USER_IDS");
    expect(parseAiBaseUrl("https://ai.example.test")).toBe("https://ai.example.test");
    expect(parseAiBaseUrl("https://ai.example.test/")).toBe("https://ai.example.test");
    expect(parseAiBaseUrl("https://ai.example.test:8443")).toBe("https://ai.example.test:8443");
    expect(parseAiBaseUrl("http://ai.example.test")).toBeNull();
    expect(parseAiBaseUrl("https://ai.example.test/x")).toBeNull();
    expect(parseAiBaseUrl("https://ai.example.test?x=1")).toBeNull();
    expect(parseAiBaseUrl("")).toBeNull();
  });

  it("derives the bot id and username defensively", () => {
    expect(botIdFromToken("123456789:AAExampleToken")).toBe("123456789");
    expect(botIdFromToken("test-bot-token-not-a-real-token")).toBeNull();
    expect(botIdFromToken(undefined)).toBeNull();
    expect(normalizeBotUsername(" @Tuibot_Bot ")).toBe("Tuibot_Bot");
    expect(normalizeBotUsername("tuibot_test_bot")).toBe("tuibot_test_bot");
    expect(normalizeBotUsername("short")).toBeNull();
    expect(normalizeBotUsername("bad-name")).toBeNull();
    expect(normalizeBotUsername(undefined)).toBeNull();
  });
});

describe("AI trigger detection", () => {
  const ai = { botId: "999", botUsername: "tuibot_test_bot" };

  it("recognizes @mentions in text, entity text_mention for the bot id, and replies to bot answers", () => {
    expect(isBotAddressed(message(), ai)).toBe(true);
    expect(isBotAddressed(message({ text: "@TUIBOT_TEST_BOT xin chào" }), ai)).toBe(true);
    expect(isBotAddressed(message({ text: undefined, caption: "@tuibot_test_bot" }), ai)).toBe(true);
    expect(isBotAddressed(message({
      text: "hello",
      entities: [{ type: "text_mention", user: { id: 999 } }],
    }), ai)).toBe(true);
    expect(isBotAddressed(message({
      text: "thế còn Hà Nội?",
      reply_to_message: botAnswer(),
    }), ai)).toBe(true);
    // Entity text_mention for another user is not addressing the bot.
    expect(isBotAddressed(message({
      text: "hello",
      entities: [{ type: "text_mention", user: { id: 42 } }],
    }), ai)).toBe(false);
    expect(isBotAddressed(message({ text: "hello cả nhà" }), ai)).toBe(false);
    expect(isBotAddressed(message({ text: "@tuibot_test_bot_extra hi" }), ai)).toBe(false);
  });

  it("identifies bot AI answers and rejects media, placeholders, errors, gold board and help text", () => {
    expect(isAiAnswerMessage(botAnswer(), "999")).toBe(true);
    expect(isAiAnswerMessage(botAnswer(), null)).toBe(true); // fallback to from.is_bot when no numeric token
    expect(isAiAnswerMessage(botAnswer({ from: { id: 987654321, is_bot: false } }), "999")).toBe(false);
    expect(isAiAnswerMessage(botAnswer({ from: { id: 999, is_bot: false } }), "999")).toBe(true);
    expect(isAiAnswerMessage(botAnswer({ from: undefined }), "999")).toBe(false);

    const rejected: Partial<TelegramMessage>[] = [
      { photo: [{ file_id: "x" }], text: undefined, caption: "👤 A\n\n📝 nội dung\n\n🔗 https://x" },
      { video: { file_id: "v" }, text: undefined },
      { document: { file_id: "d" }, text: undefined },
      { text: "⏳ Đang tải nội dung..." },
      { text: AI_THINKING_TEXT },
      { text: "❌ Không tải được nội dung.\nVideo vượt giới hạn gửi URL trực tiếp 20 MB." },
      { text: AI_NOT_CONFIGURED_TEXT },
      { text: AI_REPLY_FAILED_TEXT },
      { text: "🥇✨ GIÁ VÀNG HÔM NAY ✨🥇\n🕒 12:30 · 31/12/2026" },
      { text: "TuiBot gửi ảnh/video công khai Facebook..." },
      { text: "Đã gửi nội dung." },
      { text: "   " },
      { text: undefined },
    ];
    for (const override of rejected) {
      expect(isAiAnswerMessage(botAnswer({ ...override, caption: override.caption ?? undefined }), "999"), JSON.stringify(override)).toBe(false);
    }
  });

  it("extracts reply context only from bot AI answers and caps it", () => {
    expect(extractReplyContext(message({ reply_to_message: botAnswer() }), "999")).toBe("Hôm nay trời nắng, 30 độ.");
    expect(extractReplyContext(message({ reply_to_message: botAnswer({ photo: [{ file_id: "p" }], caption: "c" }) }), "999")).toBeUndefined();
    expect(extractReplyContext(message({ reply_to_message: botAnswer({ text: "⏳ Đang tải nội dung..." }) }), "999")).toBeUndefined();
    expect(extractReplyContext(message({ reply_to_message: { ...botAnswer(), from: { id: 5, is_bot: false } } }), "999")).toBeUndefined();
    expect(extractReplyContext(message(), "999")).toBeUndefined();
    const long = extractReplyContext(message({ reply_to_message: botAnswer({ text: "a".repeat(5_000) }) }), "999");
    expect(Array.from(long ?? "")).toHaveLength(3_500);
  });

  it("builds the prompt without the bot mention and caps it; empty mentions are ignored", () => {
    expect(extractPrompt(message(), ai)).toBe("Hôm nay thế nào?");
    expect(extractPrompt(message({ text: "@tuibot_test_bot" }), ai)).toBeNull();
    expect(extractPrompt(message({ text: "  @tuibot_test_bot   " }), ai)).toBeNull();
    expect(extractPrompt(message({ text: undefined, caption: "@tuibot_test_bot xem giúp" }), ai)).toBe("xem giúp");
    expect(stripBotMention("chào @tuibot_test_bot bạn khỏe không", "tuibot_test_bot")).toBe("chào bạn khỏe không");
    expect(Array.from(extractPrompt(message({ text: `@tuibot_test_bot ${"x".repeat(3_000)}` }), ai) ?? "")).toHaveLength(2_000);
  });

  it("flags blocked users by their numeric Telegram id", () => {
    const blocked = { blockedUserIds: new Set(["987654321"]) };
    expect(isAiBlocked(message(), blocked)).toBe(true);
    expect(isAiBlocked(message({ from: { id: 111 } }), blocked)).toBe(false);
    expect(isAiBlocked(message({ from: undefined }), blocked)).toBe(false);
  });

  it("builds system + optional assistant context + user turn with the sender name", () => {
    expect(buildMessages("sys", "câu hỏi", "An", "câu trả lời trước")).toEqual([
      { role: "system", content: "sys" },
      { role: "assistant", content: "câu trả lời trước" },
      { role: "user", content: "An: câu hỏi" },
    ]);
    expect(buildMessages("sys", "câu hỏi", undefined, undefined)).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "câu hỏi" },
    ]);
  });
});

describe("AI chat completion client", () => {
  const endpoint = { apiKey: "test-ai-key", baseUrl: "https://ai.example.test", model: "test-model" };

  it("posts to /v1/chat/completions with the configured model and bearer key", async () => {
    let captured: { authorization: string | null; body: Record<string, unknown> } | null = null;
    network.use(http.post(API_URL, async ({ request }) => {
      captured = {
        authorization: request.headers.get("authorization"),
        body: await request.json() as Record<string, unknown>,
      };
      return HttpResponse.json({ choices: [{ message: { role: "assistant", content: "  Chào bạn!  " } }] });
    }));
    const result = await chatCompletion(endpoint, [{ role: "user", content: "Xin chào" }]);
    expect(result.content).toBe("Chào bạn!");
    expect(result.status).toBe(200);
    expect(captured).toEqual({
      authorization: "Bearer test-ai-key",
      body: { model: "test-model", messages: [{ role: "user", content: "Xin chào" }] },
    });
  });

  it("joins array content parts and truncates very long answers", async () => {
    network.use(http.post(API_URL, () => HttpResponse.json({
      choices: [{ message: { content: [{ type: "text", text: "Phần 1 " }, { type: "text", text: "phần 2" }] } }],
    })));
    expect((await chatCompletion(endpoint, [{ role: "user", content: "hi" }])).content).toBe("Phần 1 phần 2");

    network.resetHandlers();
    network.use(http.post(API_URL, () => HttpResponse.json({
      choices: [{ message: { content: "z".repeat(5_000) } }],
    })));
    const long = (await chatCompletion(endpoint, [{ role: "user", content: "hi" }])).content;
    expect(long.endsWith("...")).toBe(true);
    expect(Array.from(long)).toHaveLength(AI_MAX_RESPONSE_CHARS + 3);
  });

  it("maps 401/403 to a non-retryable ai_unauthorized error", async () => {
    network.use(http.post(API_URL, () => new HttpResponse(null, { status: 401 })));
    const error = await chatCompletion(endpoint, [{ role: "user", content: "hi" }]).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OperationError);
    expect(error).toMatchObject({ code: "ai_unauthorized", retryable: false });
    network.resetHandlers();
    network.use(http.post(API_URL, () => new HttpResponse(null, { status: 403 })));
    await expect(chatCompletion(endpoint, [{ role: "user", content: "hi" }])).rejects.toMatchObject({ code: "ai_unauthorized" });
  });

  it("marks 429 and 5xx as retryable and invalid payloads as non-retryable", async () => {
    for (const status of [429, 500, 503]) {
      network.resetHandlers();
      network.use(http.post(API_URL, () => new HttpResponse(null, { status })));
      await expect(chatCompletion(endpoint, [{ role: "user", content: "hi" }]))
        .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });
    }
    network.resetHandlers();
    network.use(http.post(API_URL, () => HttpResponse.html("<html>maintenance</html>")));
    await expect(chatCompletion(endpoint, [{ role: "user", content: "hi" }]))
      .rejects.toMatchObject({ code: "invalid_resolver_response", retryable: false });

    network.resetHandlers();
    network.use(http.post(API_URL, () => HttpResponse.json({ choices: [] })));
    await expect(chatCompletion(endpoint, [{ role: "user", content: "hi" }]))
      .rejects.toMatchObject({ code: "invalid_resolver_response", retryable: false });
  });
});

describe("AI webhook start and queue consumer", () => {
  const editUrl = `https://api.telegram.org/bot${TOKEN}/editMessageText`;
  const sendUrl = `https://api.telegram.org/bot${TOKEN}/sendMessage`;
  const deleteUrl = `https://api.telegram.org/bot${TOKEN}/deleteMessage`;

  it("sends the thinking placeholder and enqueues the AI job with reply context", async () => {
    let placeholder: Record<string, any> = {};
    network.use(http.post(sendUrl, async ({ request }) => {
      placeholder = await request.json() as Record<string, any>;
      return HttpResponse.json({ ok: true, result: { message_id: 888 } });
    }));
    const ai = runtimeConfig(testEnv).ai;
    const update = message({ reply_to_message: botAnswer() });
    const started = await startAiReply(testEnv, ai, update, 12);
    expect(started).toBe(true);
    expect(placeholder).toMatchObject({
      chat_id: "-1001234567890",
      message_thread_id: undefined,
      reply_parameters: { message_id: 500, allow_sending_without_reply: true },
    });
    expect(placeholder.text).toBe(AI_THINKING_TEXT);
    expect(queuedAiJobs()).toHaveLength(1);
    expect(queuedAiJobs()[0]).toMatchObject({
      kind: "ai",
      chatId: "-1001234567890",
      messageId: 500,
      updateId: 12,
      loadingMessageId: 888,
      prompt: "Hôm nay thế nào?",
      senderName: "An",
      replyContext: "Hôm nay trời nắng, 30 độ.",
    });
  });

  it("deletes the placeholder and rethrows when the Queue rejects the AI job", async () => {
    let deleted = false;
    network.use(
      http.post(sendUrl, () => HttpResponse.json({ ok: true, result: { message_id: 889 } })),
      http.post(deleteUrl, () => { deleted = true; return HttpResponse.json({ ok: true, result: true }); }),
    );
    vi.spyOn(testEnv.JOBS, "send").mockImplementation(async () => { throw new Error("queue down"); });
    await expect(startAiReply(testEnv, runtimeConfig(testEnv).ai, message(), 13)).rejects.toThrow("queue down");
    expect(deleted).toBe(true);
    expect(queuedAiJobs()).toHaveLength(0);
  });

  it("replaces the placeholder with the AI answer", async () => {
    let edited: Record<string, any> = {};
    network.use(
      http.post(API_URL, () => HttpResponse.json({ choices: [{ message: { content: "Hôm nay nắng." } }] })),
      http.post(editUrl, async ({ request }) => {
        edited = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 777, text: "Hôm nay nắng." } });
      }),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob());
    expect(edited).toEqual({ chat_id: "-1001234567890", message_id: 777, text: "Hôm nay nắng." });
  });

  it("falls back to a new reply when the placeholder can no longer be edited", async () => {
    let sent: Record<string, any> = {};
    network.use(
      http.post(API_URL, () => HttpResponse.json({ choices: [{ message: { content: "Trả lời mới." } }] })),
      http.post(editUrl, () => new HttpResponse(null, { status: 400 })),
      http.post(sendUrl, async ({ request }) => {
        sent = await request.json() as Record<string, any>;
        return HttpResponse.json({ ok: true, result: { message_id: 910 } });
      }),
    );
    await handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob());
    expect(sent).toMatchObject({
      chat_id: "-1001234567890",
      text: "Trả lời mới.",
      reply_parameters: { message_id: 555, allow_sending_without_reply: true },
    });
  });

  it("reports failures into the placeholder (and not-configured when the feature is off)", async () => {
    const texts: string[] = [];
    network.use(http.post(editUrl, async ({ request }) => {
      texts.push((await request.json() as { text: string }).text);
      return HttpResponse.json({ ok: true, result: { message_id: 777 } });
    }));
    await reportAiFailure(testEnv, aiJob(), "upstream_http_error");
    await reportAiFailure(testEnv, aiJob(), "ai_disabled");
    expect(texts).toEqual([AI_REPLY_FAILED_TEXT, AI_NOT_CONFIGURED_TEXT]);

    const disabled: Env = { ...testEnv, AI_API_KEY: "" };
    await expect(handleAiJob(disabled, runtimeConfig(disabled).ai, aiJob()))
      .rejects.toMatchObject({ code: "ai_disabled", retryable: false });
  });

  it("surfaces retryable and non-retryable AI errors from the consumer side", async () => {
    network.use(http.post(API_URL, () => new HttpResponse(null, { status: 500 })));
    await expect(handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob()))
      .rejects.toMatchObject({ code: "upstream_http_error", retryable: true });

    network.resetHandlers();
    network.use(http.post(API_URL, () => new HttpResponse(null, { status: 401 })));
    await expect(handleAiJob(testEnv, runtimeConfig(testEnv).ai, aiJob()))
      .rejects.toMatchObject({ code: "ai_unauthorized", retryable: false });
  });
});
