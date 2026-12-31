import { describe, expect, it } from "vitest";
import {
  AI_CHAIN_MAX_CARRIER_CHARS,
  AI_CHAIN_MAX_TURNS,
  AI_CHAIN_PREFIX,
  AI_PLAIN_TEXT_LIMIT,
  ZERO_WIDTH_CHARS,
  appendCarrier,
  carrierSummary,
  decodeCarrier,
  encodeCarrier,
  extractCarrier,
  fitChain,
  fitPlainText,
  stripZeroWidth,
  type ChainTurn,
} from "../src/ai/chain.ts";
import { messageBodyText, messageBodyTextRaw, sanitizeRichMarkdown } from "../src/ai/rich.ts";
import type { TelegramMessage } from "../src/links.ts";

async function deflateBytes(text: string): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writing = (async () => {
    await writer.write(new TextEncoder().encode(text));
    await writer.close();
  })();
  const buffer = await new Response(stream.readable).arrayBuffer();
  await writing;
  return new Uint8Array(buffer);
}

async function rawCarrierFromJson(json: string): Promise<string> {
  const compressed = await deflateBytes(json);
  let binary = "";
  for (const byte of compressed) binary += String.fromCharCode(byte);
  const base64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const ascii = `${AI_CHAIN_PREFIX}${base64url}`;
  let carrier = "";
  for (let index = 0; index < ascii.length; index++) {
    const byte = ascii.charCodeAt(index);
    carrier += ZERO_WIDTH_CHARS[(byte >> 6) & 3]! + ZERO_WIDTH_CHARS[(byte >> 4) & 3]! + ZERO_WIDTH_CHARS[(byte >> 2) & 3]! + ZERO_WIDTH_CHARS[byte & 3]!;
  }
  return carrier;
}

describe("Hidden conversation chain carrier", () => {
  it("round-trips Vietnamese text, emoji, markdown tables and multiple turns", async () => {
    const turns: ChainTurn[] = [
      ["Hôm nay thời tiết Đà Nẵng thế nào?", "## Thời tiết\n\nHôm nay **nắng** ở *Đà Nẵng* 😀 ~30°C.\n\n| Khu vực | Thời tiết |\n|---|---|\n| Hà Nội | Mưa 🌧️ |"],
      ["Thế còn Hà Nội?", "Hà Nội mưa nhỏ buổi chiều, mát mẻ."],
    ];
    const carrier = await encodeCarrier(turns);
    expect(carrier.length).toBeGreaterThan(0);
    expect(carrier).toMatch(/^[\u200B\u200C\u200D\u2060]+$/);
    // U+FEFF is not part of the alphabet: trim() would delete it.
    expect(carrier).not.toContain("\uFEFF");
    expect(carrier.trim()).toBe(carrier);
    expect(await decodeCarrier(carrier)).toEqual(turns);
  });

  it("separates the carrier from visible text and picks the longest zero-width run", async () => {
    const carrier = await encodeCarrier([["Hỏi", "Đáp"]]);
    const raw = `Nội dung hiển thị\n\n${carrier}`;
    const extracted = extractCarrier(raw);
    expect(extracted.carrier).toBe(carrier);
    expect(extracted.clean).toBe("Nội dung hiển thị");
    // A short user-typed zero-width run loses to the carrier.
    expect(extractCarrier(`chữ\u200B\u200C\n\n${carrier}`).carrier).toBe(carrier);
    expect(carrierSummary(raw)).toEqual({ present: true, chars: carrier.length });
    expect(carrierSummary("không có gì")).toEqual({ present: false, chars: 0 });
    expect(extractCarrier("\uFEFF\u200B rác")).toEqual({ carrier: undefined, clean: "rác" });
  });

  it("strips zero-width characters from model output and message display text", () => {
    expect(stripZeroWidth("Xin\u200B chào\u200C\u200D\u2060 bạn\uFEFF")).toBe("Xin chào bạn");
    expect(sanitizeRichMarkdown("Xin\u200B chào\n\u200C**đậm**")).toBe("Xin chào\n**đậm**");

    const message: TelegramMessage = {
      message_id: 1,
      date: 1,
      chat: { id: -100, type: "supergroup" },
      from: { id: 999, is_bot: true },
      rich_message: { blocks: [{ type: "paragraph", text: "Câu trả lời\u200B\u200C" }, { type: "paragraph", text: "\u200B\u200C\u200D\u2060" }] },
      text: "⏳ Đang suy nghĩ...",
    };
    expect(messageBodyTextRaw(message)).toContain("\u200B\u200C\u200D\u2060");
    expect(messageBodyText(message)).toBe("Câu trả lời");
  });

  it("appends the carrier after the visible answer and respects the plain-text budget", async () => {
    const carrier = await encodeCarrier([["Hỏi", "Đáp"]]);
    expect(appendCarrier("Trả lời", carrier)).toBe(`Trả lời\n\n${carrier}`);
    expect(appendCarrier("Trả lời", "")).toBe("Trả lời");

    const short = fitPlainText("Trả lời ngắn.", carrier);
    expect(short).toBe(`Trả lời ngắn.\n\n${carrier}`);
    expect(short.length).toBeLessThanOrEqual(AI_PLAIN_TEXT_LIMIT);

    const longVisible = "x".repeat(5_000);
    const trimmed = fitPlainText(longVisible, carrier);
    expect(trimmed.length).toBeLessThanOrEqual(AI_PLAIN_TEXT_LIMIT);
    expect(trimmed.endsWith(carrier)).toBe(true);
    expect(extractCarrier(trimmed).clean.length).toBeGreaterThanOrEqual(800);

    const hugeCarrier = "\u200B".repeat(AI_CHAIN_MAX_CARRIER_CHARS);
    const dropped = fitPlainText(longVisible, hugeCarrier);
    expect(dropped.length).toBe(AI_PLAIN_TEXT_LIMIT);
    expect(extractCarrier(dropped).carrier).toBeUndefined();
  });

  it("keeps only the 20 newest pairs and the payload/carrier budgets", async () => {
    const turns: ChainTurn[] = Array.from({ length: 22 }, (_, index) => [
      `Câu hỏi số ${index + 1} ngắn?`,
      `Trả lời số ${index + 1}: ` + "nội dung ".repeat(40),
    ]);
    const fitted = await fitChain(turns);
    expect(AI_CHAIN_MAX_TURNS).toBe(20);
    expect(fitted.turns.length).toBe(AI_CHAIN_MAX_TURNS);
    expect(fitted.turns[0]![0]).toBe("Câu hỏi số 3 ngắn?");
    expect(fitted.turns[19]![0]).toBe("Câu hỏi số 22 ngắn?");
    expect(fitted.carrier.length).toBeLessThanOrEqual(AI_CHAIN_MAX_CARRIER_CHARS);
    expect(JSON.stringify({ v: 1, t: fitted.turns }).length).toBeLessThanOrEqual(24_000);
    expect(await decodeCarrier(fitted.carrier)).toEqual(fitted.turns);
  });

  it("keeps 20 realistic Vietnamese pairs inside the rich-message limit", async () => {
    const words = "thời tiết hôm nay nắng mưa gió mùa biển nhiệt độ ẩm vùng cao nguyên đồng bằng thành phố ven sông du lịch".split(" ");
    let seed = 7;
    const gen = (length: number): string => {
      let out = "";
      while (out.length < length) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        out += `${words[seed % words.length]} `;
      }
      return out.slice(0, length);
    };
    const turns: ChainTurn[] = Array.from({ length: 20 }, (_, index) => [
      `Câu hỏi số ${index + 1} về ${gen(25).trim()}?`,
      `## ${gen(20)}\n\n${gen(560)}`,
    ]);
    const fitted = await fitChain(turns);
    expect(fitted.turns).toHaveLength(20);
    expect(fitted.carrier.length).toBeLessThanOrEqual(AI_CHAIN_MAX_CARRIER_CHARS);
    // Visible answer cap (3 800) + separator + carrier must stay under Telegram's 32 768 rich limit.
    expect(3_800 + 2 + fitted.carrier.length).toBeLessThanOrEqual(32_768);
    expect(await decodeCarrier(fitted.carrier)).toEqual(fitted.turns);
  });

  it("drops the oldest pairs and shrinks the last pair when the carrier would not fit", async () => {
    // Varied Vietnamese text compresses poorly, so 20 long answers cannot fit.
    const words = ["thời tiết", "hôm nay", "nắng", "mưa", "gió mùa", "nhiệt độ", "vùng cao", "ven biển", "thành phố", "du lịch"];
    const awkward = (seed: number, length: number): string => {
      let value = seed;
      let out = "";
      while (out.length < length) {
        value = (value * 1103515245 + 12345) & 0x7fffffff;
        out += `${words[value % words.length]} `;
      }
      return out.slice(0, length);
    };
    const turns: ChainTurn[] = Array.from({ length: 20 }, (_, index) => [
      `Khu vực ${index + 1} hôm nay thế nào?`,
      awkward(index + 7, 2_000),
    ]);
    const fitted = await fitChain(turns);
    expect(fitted.carrier.length).toBeLessThanOrEqual(AI_CHAIN_MAX_CARRIER_CHARS);
    expect(fitted.turns.length).toBeLessThan(20);
    expect(fitted.turns[fitted.turns.length - 1]![0]).toBe("Khu vực 20 hôm nay thế nào?");
    expect(await decodeCarrier(fitted.carrier)).toEqual(fitted.turns);

    // A single huge CJK pair that cannot fit as-is is shrunk (stored answer ends
    // up shorter than 2 000 characters) and still decodes.
    const cjkPool = "的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从";
    let seed = 99;
    let hugeText = "";
    while (hugeText.length < 2_000) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      hugeText += cjkPool[seed % cjkPool.length];
    }
    const single = await fitChain([["Hỏi", hugeText]]);
    expect(single.carrier.length).toBeGreaterThan(0);
    expect(single.carrier.length).toBeLessThanOrEqual(AI_CHAIN_MAX_CARRIER_CHARS);
    expect(single.turns).toHaveLength(1);
    expect(single.turns[0]![1].length).toBeLessThanOrEqual(2_000);
    expect(await decodeCarrier(single.carrier)).toEqual(single.turns);
  });

  it("rejects forged, truncated, oversized and malformed carriers", async () => {
    const valid = await encodeCarrier([["Hỏi", "Đáp"]]);
    expect(await decodeCarrier(undefined)).toBeNull();
    expect(await decodeCarrier("")).toBeNull();
    expect(await decodeCarrier("không có carrier")).toBeNull();
    expect(await decodeCarrier(valid.slice(0, valid.length - 4))).toBeNull(); // truncated
    expect(await decodeCarrier(valid.replace(/\u200B/g, "\u200C"))).toBeNull(); // corrupted bytes
    expect(await decodeCarrier("\u200B".repeat(AI_CHAIN_MAX_CARRIER_CHARS + 4))).toBeNull();

    // Wrong version and wrong shape.
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 2, t: [["q", "a"]] })))).toBeNull();
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 1, t: [] })))).toBeNull();
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 1, t: [["q", 1]] })))).toBeNull();
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 1, t: [["q"]] })))).toBeNull();
    const tooMany = Array.from({ length: 21 }, () => ["q", "a"]);
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 1, t: tooMany })))).toBeNull();
    const tooLong = [["q", "a".repeat(2_001)]];
    expect(await decodeCarrier(await rawCarrierFromJson(JSON.stringify({ v: 1, t: tooLong })))).toBeNull();
    // Zero-width characters inside decoded fields are stripped.
    const withZw = await rawCarrierFromJson(JSON.stringify({ v: 1, t: [["q\u200B", "a\u200C"]] }));
    expect(await decodeCarrier(withZw)).toEqual([["q", "a"]]);
  });

  it("refuses an inflate bomb above 75 000 bytes", async () => {
    const bomb = JSON.stringify({ v: 1, t: [["q", "a".repeat(200_000)]] });
    const carrier = await rawCarrierFromJson(bomb);
    expect(carrier.length).toBeLessThan(AI_CHAIN_MAX_CARRIER_CHARS);
    expect(await decodeCarrier(carrier)).toBeNull();
  });

  it("refuses to encode more than 20 turns or an oversized payload", async () => {
    const twentyOne: ChainTurn[] = Array.from({ length: 21 }, (_, index) => [`q${index}`, `a${index}`]);
    expect(await encodeCarrier(twentyOne)).toBe("");
    const big: ChainTurn[] = Array.from({ length: 20 }, () => ["q".repeat(1_000), "a".repeat(2_000)]);
    // 60 000 chars payload exceeds the 24 000-char cap.
    expect(await encodeCarrier(big)).toBe("");
  });
});
