/**
 * Parser for the unstructured Notion quotes page.
 *
 * Handles these patterns found in the page:
 *
 * 1. SimpleQuote     - "text" - Author
 * 2. SimpleQuote     - text — Author
 * 3. GroupedAuthor   - Author Name (parent)
 *                        - quote 1
 *                        - quote 2
 * 4. TweetThread     - [Via](url) (parent)
 *                        - quote 1
 *                        - quote 2
 * 5. LongForm        - multi-line poems, long passages, song lyrics
 * 6. Leftover        - personal notes, pure links, unclear items
 */

// ── Types ──────────────────────────────────────────────────────────────────

export type ParsedItem =
  | { type: "quote"; text: string; authorHint?: string; sourceUrl?: string }
  | { type: "leftover"; raw: string; reason: string };

// ── Helpers ────────────────────────────────────────────────────────────────

/** Lines that are clearly not quotes */
const LEFTOVER_PATTERNS = [
  /^https?:\/\//,                        // bare URLs
  /^\[https?:\/\//,                      // markdown links with no text
  /^-\s*\[https?:\/\//,                  // bullet with bare link
];

/** Known author-only parent bullets (no quote text) */
const AUTHOR_ONLY_RE = /^-?\s*\*{0,2}([A-Z][a-zA-Z .'-]+(?:\s[A-Z][a-zA-Z .'-]+)*)\*{0,2}\s*$/;

/** Tweet/link thread parent: "- [Via](url)" or "- [tweet](url)" */
const TWEET_THREAD_RE = /^-?\s*\[(?:Via|tweet|via|link)\]\((https?:\/\/[^\s)]+)\)\s*$/i;

/** Looks like a URL-only bullet */
const PURE_LINK_RE = /^-?\s*\[?https?:\/\/[^\s\]]+\]?(?:\([^\)]*\))?\s*$/;

/** Lines that are clearly heading-like labels, not quotes */
const LABEL_RE = /^-?\s*\*{1,2}[A-Z][^"']+:\*{0,2}\s*$/;

/**
 * Strip leading bullet, bold markers, and normalize whitespace.
 */
function stripBullet(line: string): string {
  return line.replace(/^[-*]\s+/, "").replace(/\*\*/g, "").trim();
}

/**
 * A "long-form" item is a bullet with >= N sub-bullets that read as continuous
 * prose (a poem, passage, or song), rather than independent quotes.
 */
function isLongForm(text: string, children: string[]): boolean {
  // Heuristic: more than 5 children that are short lines (< 80 chars each)
  // suggests a poem/song, not a list of independent quotes
  if (children.length >= 5) {
    const shortLines = children.filter((c) => c.length < 80);
    if (shortLines.length / children.length > 0.7) return true;
  }
  // Also treat very long single-bullet text as long-form
  if (text.length > 400) return true;
  return false;
}

/**
 * Extract author hint from trailing attribution in a quote line.
 * Handles: "- Author", "— Author", "– Author"
 * Returns { quote, author } or null if no attribution found.
 */
function extractAttribution(
  text: string
): { quote: string; author: string } | null {
  // Match trailing " - Author", " — Author", etc.
  // Author can include letters, spaces, commas, periods, parens
  const match = text.match(
    /^(.+?)\s+[-—–]\s+([A-Z][A-Za-z0-9 .,()'"&!-]{1,60})\s*$/
  );
  if (!match) return null;

  const quote = match[1]
    .replace(/^["'"']+|["'"']+$/g, "") // strip surrounding quotes
    .trim();
  const author = match[2].trim();

  // Reject if "author" looks like more quote text (starts lowercase, too long)
  if (author.length > 60 || /^[a-z]/.test(author)) return null;

  return { quote, author };
}

// ── Main parser ────────────────────────────────────────────────────────────

/**
 * Parse the raw markdown text of the Notion quotes page into typed items.
 *
 * The Notion MCP returns the page content as markdown with:
 * - Top-level bullets: `- text`
 * - Sub-bullets (one level): `\t- text`
 */
export function parseQuotesPage(markdown: string): ParsedItem[] {
  const items: ParsedItem[] = [];

  // Split into top-level bullet blocks (each block = parent + its children)
  // A "block" starts with a line beginning with "- " and includes subsequent
  // lines that start with "\t" (sub-bullets).
  const lines = markdown.split("\n");
  const blocks: { parent: string; children: string[] }[] = [];

  let current: { parent: string; children: string[] } | null = null;

  for (const line of lines) {
    const isSubBullet = /^\t[-*]/.test(line);
    const isTopBullet = /^[-*]\s/.test(line) && !isSubBullet;
    const isBlank = line.trim() === "";

    if (isTopBullet) {
      if (current) blocks.push(current);
      current = { parent: line.trim(), children: [] };
    } else if (isSubBullet && current) {
      current.children.push(line.replace(/^\t[-*]\s+/, "").trim());
    } else if (!isBlank && current) {
      // Continuation line — append to parent
      current.parent += " " + line.trim();
    }
  }
  if (current) blocks.push(current);

  // ── Process each block ──────────────────────────────────────────────────

  for (const block of blocks) {
    const parentText = stripBullet(block.parent);
    const children = block.children;
    const hasChildren = children.length > 0;

    // Skip empty
    if (!parentText) continue;

    // ── Pure link / bare URL → leftover ──
    if (PURE_LINK_RE.test(block.parent) && !hasChildren) {
      items.push({ type: "leftover", raw: parentText, reason: "bare link" });
      continue;
    }

    // ── Label-only (e.g. "**Spies Like Us:**") → leftover ──
    if (LABEL_RE.test(block.parent) && !hasChildren) {
      items.push({ type: "leftover", raw: parentText, reason: "label/heading" });
      continue;
    }

    // ── Tweet/Via thread parent ──
    const tweetMatch = block.parent.match(TWEET_THREAD_RE);
    if (tweetMatch) {
      const sourceUrl = tweetMatch[1];
      if (!hasChildren) {
        items.push({ type: "leftover", raw: parentText, reason: "tweet link with no quotes" });
      } else if (isLongForm(parentText, children)) {
        items.push({
          type: "leftover",
          raw: [parentText, ...children].join("\n"),
          reason: "long-form tweet thread",
        });
      } else {
        for (const child of children) {
          if (!child.trim()) continue;
          const attribution = extractAttribution(child);
          items.push({
            type: "quote",
            text: attribution?.quote ?? child.replace(/^["'"']+|["'"']+$/g, "").trim(),
            authorHint: attribution?.author,
            sourceUrl,
          });
        }
      }
      continue;
    }

    // ── Author-only parent with quote children ──
    const authorMatch = block.parent.match(AUTHOR_ONLY_RE);
    if (authorMatch && hasChildren) {
      const authorHint = authorMatch[1].trim();

      if (isLongForm(parentText, children)) {
        // e.g. Bukowski's Bluebird poem
        items.push({
          type: "leftover",
          raw: [authorHint, ...children].join("\n"),
          reason: "long-form / poem",
        });
        continue;
      }

      for (const child of children) {
        if (!child.trim()) continue;
        // Some children are sub-labels or links
        if (PURE_LINK_RE.test(child)) {
          items.push({ type: "leftover", raw: child, reason: "bare link in group" });
          continue;
        }
        const cleanChild = child.replace(/^["'"']+|["'"']+$/g, "").trim();
        items.push({ type: "quote", text: cleanChild, authorHint });
      }
      continue;
    }

    // ── Parent has children but isn't a known pattern ──
    // Could be a named group (PFT quotes, Dorothy Parker, etc.)
    if (hasChildren) {
      if (isLongForm(parentText, children)) {
        items.push({
          type: "leftover",
          raw: [parentText, ...children].join("\n"),
          reason: "long-form",
        });
        continue;
      }

      // Treat parent as a label / author hint
      const authorHint = extractAttribution(parentText)?.author ?? parentText;
      for (const child of children) {
        if (!child.trim() || PURE_LINK_RE.test(child)) continue;
        items.push({
          type: "quote",
          text: child.replace(/^["'"']+|["'"']+$/g, "").trim(),
          authorHint,
        });
      }
      continue;
    }

    // ── No children — single-bullet quote ──

    // Leftover patterns (bare URLs, etc.)
    if (LEFTOVER_PATTERNS.some((re) => re.test(parentText))) {
      items.push({ type: "leftover", raw: parentText, reason: "leftover pattern match" });
      continue;
    }

    // Long single-bullet text (poems embedded as one bullet)
    if (parentText.length > 400) {
      items.push({ type: "leftover", raw: parentText, reason: "too long — passage/poem" });
      continue;
    }

    // Try to extract attribution from the text itself
    const attribution = extractAttribution(parentText);
    if (attribution) {
      items.push({
        type: "quote",
        text: attribution.quote,
        authorHint: attribution.author,
      });
    } else {
      // No clear attribution — still treat as a quote, Claude will research it
      const cleanText = parentText.replace(/^["'"']+|["'"']+$/g, "").trim();
      // Final sanity check: skip if it's very short and looks like a personal note
      if (cleanText.length < 10) {
        items.push({ type: "leftover", raw: cleanText, reason: "too short" });
      } else {
        items.push({ type: "quote", text: cleanText });
      }
    }
  }

  return items;
}

// ── Summary ────────────────────────────────────────────────────────────────

export function summarize(items: ParsedItem[]): {
  quotes: number;
  leftovers: number;
  leftoverReasons: Record<string, number>;
} {
  const quotes = items.filter((i) => i.type === "quote").length;
  const leftovers = items.filter((i) => i.type === "leftover");
  const leftoverReasons: Record<string, number> = {};
  for (const l of leftovers) {
    if (l.type === "leftover") {
      leftoverReasons[l.reason] = (leftoverReasons[l.reason] ?? 0) + 1;
    }
  }
  return { quotes, leftovers: leftovers.length, leftoverReasons };
}
