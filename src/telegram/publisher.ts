import { OperationError } from "../lib/util.ts";
import { validateFacebookMediaUrl } from "../resolver/facebed.ts";
import type { ResolvedMedia, Topic } from "../types.ts";
import { formData, telegramCall, topicFields } from "./client.ts";

export async function publishPost(token: string, topic: Topic, media: ResolvedMedia[], fetcher: typeof fetch = fetch): Promise<{ messageIds: number[]; fileId?: string }> {
  if (!media.length) throw new OperationError("No media to publish", "no_media", false);
  if (media[0]!.kind === "video") return publishVideo(token, topic, media[0]!, fetcher);
  const messageIds: number[] = [];
  for (let offset = 0; offset < media.length; offset += 10) {
    const group = media.slice(offset, offset + 10);
    if (group.length === 1) {
      const result = await telegramCall(token, "sendPhoto", JSON.stringify({ ...topicFields(topic), photo: group[0]!.sourceUrl }), "application/json", { fetcher });
      messageIds.push(...result.map((message) => message.message_id));
    } else {
      const result = await telegramCall(token, "sendMediaGroup", JSON.stringify({
        ...topicFields(topic),
        media: group.map((item) => ({ type: "photo", media: item.sourceUrl })),
      }), "application/json", { fetcher });
      messageIds.push(...result.map((message) => message.message_id));
    }
  }
  return { messageIds };
}

async function publishVideo(token: string, topic: Topic, media: ResolvedMedia, fetcher: typeof fetch): Promise<{ messageIds: number[]; fileId?: string }> {
  if (media.size !== null && media.size > 50 * 1024 * 1024) throw new OperationError("Video is too large for Telegram", "too_large", false);
  if (media.size !== null && media.size <= 20 * 1024 * 1024) {
    const result = await telegramCall(token, "sendVideo", JSON.stringify({ ...topicFields(topic), video: media.sourceUrl, supports_streaming: true }), "application/json", { fetcher });
    return { messageIds: result.map((item) => item.message_id), fileId: videoFileId(result) };
  }
  // Unknown or large lengths are not prevalidated. Do not automatically buffer,
  // download twice, or risk duplicate multipart delivery on the Free plan.
  throw new OperationError(
    media.size === null ? "The video length is unknown; use Telegram's direct URL download" : "This video exceeds the Telegram direct-URL limit and streaming is not enabled",
    media.size === null ? "invalid_media" : "too_large",
    false,
  );
}

function videoFileId(messages: { video?: { file_id?: string } }[]): string | undefined {
  return messages[0]?.video?.file_id;
}

export async function sendTopicMessage(token: string, topic: Topic, text: string): Promise<number | undefined> {
  const result = await telegramCall(token, "sendMessage", JSON.stringify({ ...topicFields(topic), text, disable_web_page_preview: true }), "application/json");
  return result[0]?.message_id;
}
