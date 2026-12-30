import { createExecutionContext } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import worker from "../src/index.ts";
import { DOWNLOAD_FAILED_TEXT, limitationMessages } from "../src/telegram/client.ts";
import type { LinkJob } from "../src/types.ts";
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
    const batch = { messages: [message] } as unknown as MessageBatch<LinkJob>;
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
    const batch = { messages: [message] } as unknown as MessageBatch<LinkJob>;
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
