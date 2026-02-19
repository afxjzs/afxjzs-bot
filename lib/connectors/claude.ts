import Anthropic from "@anthropic-ai/sdk";
import { EnrichedQuote } from "../types";

const client = new Anthropic();

// Mirrors the Tags multi-select options in your Notion database
const TAGS = [
  "creativity", "art", "authenticity", "optimism", "music", "acceptance",
  "jealousy", "wisdom", "philosophy", "politics", "military", "democracy",
  "pop culture", "emotion", "grief", "mental health", "humor", "career",
  "advice", "talent", "religion", "kindness", "TV", "science", "space",
  "poetic", "bittersweet", "technology", "social commentary", "mindfulness",
  "happiness", "entertainment", "history", "America", "constitution", "sports",
  "basketball", "nationalism", "trust", "relationships", "stoicism",
  "self-improvement", "inequality", "motivation", "audacity", "inspiration",
  "personal", "travel", "capitalism", "immigration", "patriotism",
  "self-expression", "education", "curiosity", "unity", "conflict",
];

export async function enrichQuote(quote: string): Promise<EnrichedQuote> {
  const message = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 1024,
    messages: [
      {
        role: "user",
        content: `You are a quote researcher. Given a message containing a quote (possibly with a label like "quote:", surrounding quotation marks, or an attribution like "- Author"), extract and research it.

Return a JSON object with:

- quote: The clean quote text ONLY. Strip any prefix (e.g. "quote:"), surrounding quotation marks, and any trailing attribution (e.g. "- GZA", "— Voltaire"). Just the words of the quote itself.
- author: Full name of who said/wrote it. Use any attribution hint in the message. "Unknown" if genuinely unclear.
- date: Year or approximate period (e.g. "1851", "~400 BC", "2003"). Empty string if unknown.
- confidence: "high" | "medium" | "low" — how confident are you about the attribution?
- notes: 1–2 sentences of interesting context (origin, misattribution history, etc.). Do NOT include confidence level here.
- tags: Array of 2–5 tags from this list only: [${TAGS.join(", ")}]

Message: "${quote}"

Respond ONLY with valid JSON. No markdown, no explanation.`,
      },
    ],
  });

  const raw =
    message.content[0].type === "text" ? message.content[0].text : "";

  // Strip markdown code fences if Claude adds them anyway
  const json = raw.replace(/^```(?:json)?\n?/m, "").replace(/```$/m, "").trim();

  const enriched = JSON.parse(json) as EnrichedQuote;

  // Strip any surrounding quotation marks Claude leaves on the quote text
  enriched.quote = enriched.quote.replace(/^["'"'\u201C\u201D]+|["'"'\u201C\u201D]+$/g, "").trim();

  return enriched;
}
