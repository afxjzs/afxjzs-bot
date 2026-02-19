#!/usr/bin/env npx ts-node --esm
/**
 * Migration script: Notion quotes page → Quotes database
 *
 * Usage:
 *   DRY_RUN=true npx ts-node scripts/migrate-quotes.ts   # preview only
 *   npx ts-node scripts/migrate-quotes.ts                # actually migrate
 *
 * Requires .env.local to be populated.
 */

import * as fs from "fs";
import * as path from "path";
import * as readline from "readline";

// Load .env.local manually (no dotenv dependency needed)
function loadEnv() {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!fs.existsSync(envPath)) {
    console.error("❌ .env.local not found. Copy .env.local.example and fill it in.");
    process.exit(1);
  }
  const lines = fs.readFileSync(envPath, "utf-8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const [key, ...rest] = trimmed.split("=");
    const value = rest.join("=").replace(/^["']|["']$/g, "").trim();
    if (key && value && !process.env[key]) {
      process.env[key] = value;
    }
  }
}

loadEnv();

// ── Imports (after env is loaded) ──────────────────────────────────────────

import { Client } from "@notionhq/client";
import { parseQuotesPage, summarize } from "../lib/parsers/quotes-page";
import { enrichQuote } from "../lib/connectors/claude";
import { addQuote } from "../lib/connectors/notion";
import { sendMessage } from "../lib/connectors/telegram";

// ── Config ─────────────────────────────────────────────────────────────────

const QUOTES_PAGE_ID = "17a563a2484d800497d9db84e1350ec4"; // your Quotes page
const OVERFLOW_PAGE_PARENT_ID = "17a563a2484d800497d9db84e1350ec4"; // same page as parent
const DRY_RUN = process.env.DRY_RUN === "true";
const DELAY_MS = 1000; // 1s between Claude calls to avoid rate limits
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID; // set this in .env.local

// ── Helpers ────────────────────────────────────────────────────────────────

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(msg: string) {
  process.stdout.write(msg + "\n");
}

async function confirm(question: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question + " [y/N] ", (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === "y");
    });
  });
}

// ── Fetch the raw page markdown from Notion ────────────────────────────────

async function fetchNotionPageMarkdown(pageId: string): Promise<string> {
  const notion = new Client({ auth: process.env.NOTION_TOKEN });

  // Fetch all blocks from the page
  const blocks: string[] = [];
  let cursor: string | undefined;

  do {
    const response = await notion.blocks.children.list({
      block_id: pageId,
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });

    for (const block of response.results) {
      const b = block as Record<string, unknown>;
      const type = b.type as string;
      const blockData = b[type] as Record<string, unknown> | undefined;

      if (!blockData) continue;

      const richText = blockData.rich_text as Array<{ plain_text: string }> | undefined;
      const text = richText?.map((t) => t.plain_text).join("") ?? "";

      if (type === "bulleted_list_item") {
        // Check for children (sub-bullets)
        const hasChildren = b.has_children as boolean;
        blocks.push(`- ${text}`);

        if (hasChildren) {
          const children = await notion.blocks.children.list({
            block_id: b.id as string,
            page_size: 100,
          });
          for (const child of children.results) {
            const c = child as Record<string, unknown>;
            const cType = c.type as string;
            const cData = c[cType] as Record<string, unknown> | undefined;
            const cText = (cData?.rich_text as Array<{ plain_text: string }>)
              ?.map((t) => t.plain_text)
              .join("") ?? "";
            if (cText) blocks.push(`\t- ${cText}`);
          }
        }
      }
      // Skip non-bullet blocks (headings, paragraphs, etc. — not in this page)
    }

    cursor = response.has_more ? (response.next_cursor ?? undefined) : undefined;
  } while (cursor);

  return blocks.join("\n");
}

// ── Create the Overflow Notion page ───────────────────────────────────────

async function createOverflowPage(leftovers: string[]): Promise<string> {
  const notion = new Client({ auth: process.env.NOTION_TOKEN });

  // Notion blocks: each leftover item becomes a bulleted list item
  // Max 100 blocks per API call
  const chunks: string[][] = [];
  for (let i = 0; i < leftovers.length; i += 90) {
    chunks.push(leftovers.slice(i, i + 90));
  }

  const firstChunk = chunks[0] ?? [];

  const page = await notion.pages.create({
    parent: { page_id: OVERFLOW_PAGE_PARENT_ID },
    properties: {
      title: [{ text: { content: "Quotes (Overflow)" } }],
    },
    children: firstChunk.map((text) => ({
      object: "block" as const,
      type: "bulleted_list_item" as const,
      bulleted_list_item: {
        rich_text: [{ type: "text" as const, text: { content: text.slice(0, 2000) } }],
      },
    })),
  });

  // Append remaining chunks
  for (let i = 1; i < chunks.length; i++) {
    await notion.blocks.children.append({
      block_id: page.id,
      children: chunks[i].map((text) => ({
        object: "block" as const,
        type: "bulleted_list_item" as const,
        bulleted_list_item: {
          rich_text: [{ type: "text" as const, text: { content: text.slice(0, 2000) } }],
        },
      })),
    });
  }

  return page.id;
}

// ── Main ───────────────────────────────────────────────────────────────────

async function main() {
  log("\n📚 Quotes Migration Script");
  log(DRY_RUN ? "   Mode: DRY RUN (nothing will be written)\n" : "   Mode: LIVE\n");

  // 1. Fetch and parse the page
  log("Fetching Notion quotes page...");
  const markdown = await fetchNotionPageMarkdown(QUOTES_PAGE_ID);
  const items = parseQuotesPage(markdown);
  const summary = summarize(items);

  const quotes = items.filter((i) => i.type === "quote");
  const leftovers = items.filter((i) => i.type === "leftover");

  log(`\n📊 Parse results:`);
  log(`   Quotes found:    ${summary.quotes}`);
  log(`   Leftovers found: ${summary.leftovers}`);
  log(`\n   Leftover breakdown:`);
  for (const [reason, count] of Object.entries(summary.leftoverReasons)) {
    log(`     ${reason}: ${count}`);
  }

  log(`\n📝 First 10 quotes preview:`);
  for (const q of quotes.slice(0, 10)) {
    if (q.type === "quote") {
      log(`   • "${q.text.slice(0, 80)}${q.text.length > 80 ? "…" : ""}"${q.authorHint ? ` — ${q.authorHint}` : ""}`);
    }
  }

  log(`\n🗑️  First 10 leftovers preview:`);
  for (const l of leftovers.slice(0, 10)) {
    if (l.type === "leftover") {
      log(`   [${l.reason}] ${l.raw.slice(0, 80)}${l.raw.length > 80 ? "…" : ""}`);
    }
  }

  if (DRY_RUN) {
    log("\n✅ Dry run complete. Set DRY_RUN=false to run for real.\n");
    return;
  }

  // 2. Confirm before writing
  const ok = await confirm(
    `\nReady to enrich ${quotes.length} quotes via Claude and write to Notion. Continue?`
  );
  if (!ok) {
    log("Aborted.");
    return;
  }

  // 3. Process quotes
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];

  for (let i = 0; i < quotes.length; i++) {
    const item = quotes[i];
    if (item.type !== "quote") continue;

    // Build the message to Claude — include author hint if we have one
    const message = item.authorHint
      ? `${item.text} - ${item.authorHint}`
      : item.text;

    process.stdout.write(`[${i + 1}/${quotes.length}] Processing… `);

    try {
      const enriched = await enrichQuote(message);
      if (item.sourceUrl) enriched.sourceUrl = item.sourceUrl;
      await addQuote(enriched);
      process.stdout.write(`✅ "${enriched.quote.slice(0, 50)}…"\n`);
      succeeded++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stdout.write(`❌ ${msg}\n`);
      errors.push(`"${message.slice(0, 60)}": ${msg}`);
      failed++;
    }

    // Rate limit between calls
    if (i < quotes.length - 1) await sleep(DELAY_MS);
  }

  // 4. Create overflow page
  log(`\nCreating Overflow page with ${leftovers.length} items…`);
  const leftoverTexts = leftovers.map((l) =>
    l.type === "leftover" ? `[${l.reason}] ${l.raw}` : ""
  ).filter(Boolean);

  const overflowPageId = await createOverflowPage(leftoverTexts);
  log(`✅ Overflow page created: https://notion.so/${overflowPageId.replace(/-/g, "")}`);

  // 5. Summary
  const summaryMsg = [
    `✅ Migration complete`,
    ``,
    `Quotes processed: ${quotes.length}`,
    `  Succeeded: ${succeeded}`,
    `  Failed: ${failed}`,
    `Overflow page: ${leftovers.length} items`,
    ...(errors.length ? [`\nErrors:\n${errors.slice(0, 5).join("\n")}`] : []),
  ].join("\n");

  log("\n" + summaryMsg);

  // 6. Send Telegram summary if chat ID is set
  if (TELEGRAM_CHAT_ID) {
    await sendMessage(parseInt(TELEGRAM_CHAT_ID, 10), summaryMsg);
    log("📱 Summary sent to Telegram.");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
