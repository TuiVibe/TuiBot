export const PRIVATE_CHAT_ID = "-1001234567890";
export const SOURCE_URL = "https://www.facebook.com/share/p/1DemoFbPost/";
export const REEL_URL = "https://www.facebook.com/share/r/1DemoFbReel/";

export function groupUpdate(updateId = 100_000, threadId: number | null = 42) {
  return {
    update_id: updateId,
    message: {
      message_id: 500 + updateId % 100,
      chat: { id: Number(PRIVATE_CHAT_ID), type: "supergroup" },
      from: { id: 987654321 },
      message_thread_id: threadId ?? undefined,
      text: "Xem bài này: https://www.facebook.com/share/p/1DemoFbPost/",
      date: 1_767_000_000,
    },
  };
}

export function privateAdminUpdate(fromId = 123456789, text = "/status", updateId = 200_000) {
  return {
    update_id: updateId,
    message: {
      message_id: 900 + updateId % 100,
      chat: { id: fromId, type: "private" },
      from: { id: fromId },
      text,
      date: 1_767_000_000,
    },
  };
}
