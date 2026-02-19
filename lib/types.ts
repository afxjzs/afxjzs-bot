export interface QuoteJob {
  quote: string;
  chat_id: number;
  message_id: number;
  submitted_at: string;
}

export interface EnrichedQuote {
  author: string;
  date: string;
  confidence: "high" | "medium" | "low";
  notes: string;
  tags: string[];
}

// Extendable job type for future processors
export type JobType = "quote";

export interface Job<T = unknown> {
  type: JobType;
  payload: T;
}
