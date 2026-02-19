import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { publishQuoteJob } from "../../lib/queue";
import { sendMessage } from "../../lib/connectors/telegram";

const TelegramUpdateSchema = z.object({
  update_id: z.number(),
  message: z
    .object({
      message_id: z.number(),
      chat: z.object({ id: z.number() }),
      text: z.string().optional(),
    })
    .optional(),
});

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  // Verify the request is actually from Telegram
  const secret = req.headers["x-telegram-bot-api-secret-token"];
  if (secret !== process.env.TELEGRAM_WEBHOOK_SECRET) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = TelegramUpdateSchema.safeParse(req.body);

  // Return 200 for anything we can't handle — avoids Telegram retry loops
  if (!parsed.success || !parsed.data.message?.text) {
    res.status(200).json({ ok: true });
    return;
  }

  const { message } = parsed.data;
  const { text, chat, message_id } = message;

  // Fire-and-forget: acknowledge Telegram immediately, process async via QStash
  await publishQuoteJob({
    quote: text,
    chat_id: chat.id,
    message_id,
    submitted_at: new Date().toISOString(),
  });

  await sendMessage(chat.id, `📝 Got it\\! Researching that quote\\.\\.\\.`, message_id);

  res.status(200).json({ ok: true });
}
