import { Client } from "@notionhq/client";
import { EnrichedQuote } from "../types";

const notion = new Client({ auth: process.env.NOTION_TOKEN });

/**
 * Search the Quotes database for entries that might match the given text.
 * Uses Notion's title "contains" filter on the first meaningful chunk of the quote.
 */
export async function searchSimilarQuotes(
  quoteText: string
): Promise<Array<{ quote: string; author: string }>> {
  // Take first 40 chars as search term — enough to be selective, short enough to match variants
  const searchTerm = quoteText.trim().slice(0, 40);

  const response = await notion.databases.query({
    database_id: process.env.NOTION_QUOTES_DB_ID!,
    filter: {
      property: "Quote",
      title: { contains: searchTerm },
    },
    page_size: 5,
  });

  return response.results.map((page) => {
    const p = page as Record<string, unknown>;
    const props = p.properties as Record<string, Record<string, unknown>>;
    const titleArr = props.Quote?.title as Array<{ plain_text: string }> | undefined;
    const authorName = (props.Author?.select as { name?: string } | null)?.name ?? "Unknown";
    const quoteStr = titleArr?.map((t) => t.plain_text).join("") ?? "";
    return { quote: quoteStr, author: authorName };
  });
}

export async function addQuote(enriched: EnrichedQuote): Promise<void> {
  await notion.pages.create({
    parent: { database_id: process.env.NOTION_QUOTES_DB_ID! },
    properties: {
      Quote: {
        title: [{ text: { content: enriched.quote } }],
      },
      Author: {
        // select accepts new option names — Notion creates them automatically
        select: { name: enriched.author },
      },
      Date: {
        rich_text: [{ text: { content: enriched.date } }],
      },
      Confidence: {
        select: { name: enriched.confidence },
      },
      Notes: {
        rich_text: [{ text: { content: enriched.notes } }],
      },
      Tags: {
        multi_select: enriched.tags.map((tag) => ({ name: tag })),
      },
      ...(enriched.sourceUrl
        ? { URL: { url: enriched.sourceUrl } }
        : {}),
    },
  });
}
