export interface QuoteJob {
  quote: string;
  chat_id: number;
  message_id: number;
  submitted_at: string;
}

export interface EnrichedQuote {
  quote: string;       // cleaned quote text only, no attribution or prefix
  author: string;
  date: string;
  confidence: "high" | "medium" | "low";
  notes: string;
  tags: string[];
  sourceUrl?: string;  // original source link (tweet, article, etc.) — not from Claude
}

// Extendable job type for future processors
export type JobType = "quote";

export interface Job<T = unknown> {
  type: JobType;
  payload: T;
}
