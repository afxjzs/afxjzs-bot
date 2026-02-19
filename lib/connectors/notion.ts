import { Client } from "@notionhq/client";
import { EnrichedQuote } from "../types";

const notion = new Client({ auth: process.env.NOTION_TOKEN });

export async function addQuote(
  quote: string,
  enriched: EnrichedQuote
): Promise<void> {
  await notion.pages.create({
    parent: { database_id: process.env.NOTION_QUOTES_DB_ID! },
    properties: {
      Quote: {
        title: [{ text: { content: quote } }],
      },
      Author: {
        // select accepts new option names — Notion creates them automatically
        select: { name: enriched.author },
      },
      Date: {
        rich_text: [{ text: { content: enriched.date } }],
      },
      Notes: {
        rich_text: [
          {
            text: {
              content: `[${enriched.confidence} confidence] ${enriched.notes}`,
            },
          },
        ],
      },
      Tags: {
        multi_select: enriched.tags.map((tag) => ({ name: tag })),
      },
    },
  });
}
