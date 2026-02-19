import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Receiver } from "@upstash/qstash";
import { enrichQuote, checkForDuplicate } from "../../lib/connectors/claude";
import { addQuote, searchSimilarQuotes } from "../../lib/connectors/notion";
import { sendMessage } from "../../lib/connectors/telegram";
import type { QuoteJob } from "../../lib/types";

// Disable Vercel's body parsing so we can read the raw body for QStash signature verification
export const config = {
  api: { bodyParser: false },
};

const receiver = new Receiver({
  currentSigningKey: process.env.QSTASH_CURRENT_SIGNING_KEY!,
  nextSigningKey: process.env.QSTASH_NEXT_SIGNING_KEY!,
});

function readRawBody(req: VercelRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => (data += chunk.toString()));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const CONFIDENCE_EMOJI: Record<string, string> = {
  high: "✅",
  medium: "⚠️",
  low: "❓",
};

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  const rawBody = await readRawBody(req);
  const signature = req.headers["upstash-signature"] as string;

  // Verify this request came from QStash (not an arbitrary caller)
  try {
    await receiver.verify({ signature, body: rawBody });
  } catch {
    res.status(401).json({ error: "Invalid QStash signature" });
    return;
  }

  const { quote, chat_id, message_id } = JSON.parse(rawBody) as QuoteJob;

  try {
    // ── Dupe check before doing any expensive work ──────────────────────────
    const candidates = await searchSimilarQuotes(quote);
    if (candidates.length > 0) {
      const dupeResult = await checkForDuplicate(quote, candidates);
      if (dupeResult.isDuplicate) {
        await sendMessage(
          chat_id,
          `⚠️ *Already in there*\n\n_"${dupeResult.matchingQuote}"_\n— ${dupeResult.matchingAuthor}\n\nSend \`add anyway: ${quote}\` if you want to add it regardless.`,
          message_id
        );
        res.status(200).json({ ok: true, duplicate: true });
        return;
      }
    }

    // ── No duplicate — enrich and add ───────────────────────────────────────
    const enriched = await enrichQuote(quote);
    await addQuote(enriched);

    const emoji = CONFIDENCE_EMOJI[enriched.confidence] ?? "❓";
    const tagList = enriched.tags.join(", ");
    const datePart = enriched.date ? ` _(${enriched.date})_` : "";

    await sendMessage(
      chat_id,
      `${emoji} *Added to Notion*\n\n_"${enriched.quote}"_\n\n*Author:* ${enriched.author}${datePart}\n*Tags:* ${tagList}\n\n${enriched.notes}`,
      message_id
    );

    res.status(200).json({ ok: true });
  } catch (error) {
    console.error("Error processing quote:", error);

    // Let the user know something went wrong; QStash will retry this endpoint
    await sendMessage(
      chat_id,
      `Something went wrong processing that quote — will retry automatically.`,
      message_id
    ).catch(() => {}); // Don't throw if Telegram also fails

    // Return 500 so QStash knows to retry
    res.status(500).json({ error: "Processing failed" });
  }
}
