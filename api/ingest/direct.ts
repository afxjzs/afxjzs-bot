import type { VercelRequest, VercelResponse } from "@vercel/node";
import { z } from "zod";
import { enrichQuote } from "../../lib/connectors/claude";
import { addQuote } from "../../lib/connectors/notion";

// A lightweight shared-secret auth — set INGEST_SECRET in your Vercel env vars
// to something long and random (openssl rand -hex 32)
function isAuthorized(req: VercelRequest): boolean {
  const secret =
    req.headers["x-ingest-secret"] ?? req.query["secret"];
  return secret === process.env.INGEST_SECRET;
}

const QuoteInputSchema = z.object({
  text: z.string(),
  sourceUrl: z.string().url().optional(),
});

const BodySchema = z.object({
  // Single quote string, single object with optional URL, or array of either
  quotes: z.union([
    z.string(),
    QuoteInputSchema,
    z.array(z.union([z.string(), QuoteInputSchema])),
  ]),
});

export default async function handler(
  req: VercelRequest,
  res: VercelResponse
): Promise<void> {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  if (!isAuthorized(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }

  const parsed = BodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid body", details: parsed.error.flatten() });
    return;
  }

  const { quotes: rawQuotes } = parsed.data;
  const quoteList = Array.isArray(rawQuotes) ? rawQuotes : [rawQuotes];

  // Normalize to { text, sourceUrl? } objects
  const normalized = quoteList.map((q) =>
    typeof q === "string" ? { text: q, sourceUrl: undefined } : q
  );

  const results: Array<{ quote: string; status: "ok" | "error"; error?: string }> = [];

  for (const item of normalized) {
    try {
      const enriched = await enrichQuote(item.text);
      if (item.sourceUrl) enriched.sourceUrl = item.sourceUrl;
      await addQuote(enriched);
      results.push({ quote: enriched.quote, status: "ok" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ quote: item.text, status: "error", error: message });
    }
  }

  const failed = results.filter((r) => r.status === "error");
  res.status(failed.length === results.length ? 500 : 200).json({
    processed: results.length,
    succeeded: results.length - failed.length,
    failed: failed.length,
    results,
  });
}
