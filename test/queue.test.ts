import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { DOWNLOAD_FAILED_TEXT, limitationMessages } from "../src/telegram/client.ts";
import { AI_REPLY_FAILED_TEXT } from "../src/ai/chat.ts";
import type { AiJob, LinkJob, QueueJob } from "../src/types.ts";
import { network } from "./network.ts";
import { testEnv } from "./test-env.ts";

const TOKEN = "test-bot-token-not-a-real-token";
const CHAT_ID = "-1001234567890";
const SOURCE = "https://www.facebook.com/share/p/1DemoFbPost/";

const job: LinkJob = {
  id: "retry-job",
  chatId: CHAT_ID,
  messageId: 555,
  threadId: 42,
  updateId: 1,
  loadingMessageId: 777,
  links: [{ originalUrl: SOURCE, canonicalUrl: SOURCE, kind: "photo_post", provider: "facebook", position: 0 }],
};

function queueMessage(attempts: number) {
  return {
    body: job,
    attempts,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

describe("Queue retry handling", () => {
  it("keeps the loading placeholder and retries while Queue attempts remain", async () => {
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
    );
    const message = queueMessage(1);
    const batch = { messages: [message] } as unknown as MessageBatch<QueueJob>;
    await worker.queue!(batch, testEnv, createExecutionContext());
    expect(message.retry).toHaveBeenCalledTimes(1);
    expect(message.ack).not.toHaveBeenCalled();
  });

  it("reports retry exhaustion into the loading placeholder on the last attempt", async () => {
    const edits: Record<string, unknown>[] = [];
    network.use(
      http.get("https://www.facebook.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
      http.get("https://facebed.com/share/p/1DemoFbPost/", () => new HttpResponse(null, { status: 429, headers: { "retry-after": "0" } })),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        edits.push(await request.json() as Record<string, unknown>);
        return HttpResponse.json({ ok: true, result: { message_id: 777 } });
      }),
    );
    const message = queueMessage(4);
    const batch = { messages: [message] } as unknown as MessageBatch<QueueJob>;
    await worker.queue!(batch, testEnv, createExecutionContext());
    expect(message.retry).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledTimes(1);
    expect(edits).toEqual([{
      chat_id: CHAT_ID,
      message_id: 777,
      text: `${DOWNLOAD_FAILED_TEXT}\n${limitationMessages.retry_exhausted}`,
    }]);
  });
});

const aiJob: AiJob = {
  kind: "ai",
  id: "ai-job",
  chatId: CHAT_ID,
  messageId: 556,
  threadId: 42,
  updateId: 2,
  loadingMessageId: 778,
  prompt: "Hôm nay thế nào?",
  senderName: "An",
};

const AI_API_URL = "https://ai.example.test/v1/chat/completions";

function aiQueueMessage(attempts: number) {
  return {
    body: aiJob,
    attempts,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

describe("Queue AI chat job handling", () => {
  it("replaces the thinking placeholder with the AI answer and acknowledges", async () => {
    const edits: Record<string, unknown>[] = [];
    let authorization: string | null = null;
    network.use(
      http.post(AI_API_URL, async ({ request }) => {
        authorization = request.headers.get("authorization");
        return HttpResponse.json({ choices: [{ message: { content: "Hôm nay nắng." } }] });
      }),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        edits.push(await request.json() as Record<string, unknown>);
        return HttpResponse.json({ ok: true, result: { message_id: 778 } });
      }),
    );
    const message = aiQueueMessage(1);
    const batch = { messages: [message] } as unknown as MessageBatch<QueueJob>;
    await worker.queue!(batch, testEnv, createExecutionContext());
    expect(message.retry).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledTimes(1);
    expect(authorization).toBe("Bearer test-ai-key");
    expect(edits).toEqual([{ chat_id: CHAT_ID, message_id: 778, rich_message: { markdown: "Hôm nay nắng." } }]);
  });

  it("retries transient AI failures up to 3 deliveries, then reports into the placeholder", async () => {
    network.use(http.post(AI_API_URL, () => new HttpResponse(null, { status: 429 })));
    const first = aiQueueMessage(1);
    await worker.queue!({ messages: [first] } as unknown as MessageBatch<QueueJob>, testEnv, createExecutionContext());
    expect(first.retry).toHaveBeenCalledTimes(1);
    expect(first.ack).not.toHaveBeenCalled();

    const second = aiQueueMessage(2);
    await worker.queue!({ messages: [second] } as unknown as MessageBatch<QueueJob>, testEnv, createExecutionContext());
    expect(second.retry).toHaveBeenCalledTimes(1);
    expect(second.ack).not.toHaveBeenCalled();

    const edits: Record<string, unknown>[] = [];
    network.use(http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
      edits.push(await request.json() as Record<string, unknown>);
      return HttpResponse.json({ ok: true, result: { message_id: 778 } });
    }));
    const last = aiQueueMessage(3);
    await worker.queue!({ messages: [last] } as unknown as MessageBatch<QueueJob>, testEnv, createExecutionContext());
    expect(last.retry).not.toHaveBeenCalled();
    expect(last.ack).toHaveBeenCalledTimes(1);
    expect(edits).toEqual([{ chat_id: CHAT_ID, message_id: 778, text: AI_REPLY_FAILED_TEXT }]);
  });

  it("does not retry a rejected API key and reports the failure immediately", async () => {
    const edits: Record<string, unknown>[] = [];
    network.use(
      http.post(AI_API_URL, () => new HttpResponse(null, { status: 401 })),
      http.post(`https://api.telegram.org/bot${TOKEN}/editMessageText`, async ({ request }) => {
        edits.push(await request.json() as Record<string, unknown>);
        return HttpResponse.json({ ok: true, result: { message_id: 778 } });
      }),
    );
    const message = aiQueueMessage(1);
    await worker.queue!({ messages: [message] } as unknown as MessageBatch<QueueJob>, testEnv, createExecutionContext());
    expect(message.retry).not.toHaveBeenCalled();
    expect(message.ack).toHaveBeenCalledTimes(1);
    expect(edits).toEqual([{ chat_id: CHAT_ID, message_id: 778, text: AI_REPLY_FAILED_TEXT }]);
  });
});
