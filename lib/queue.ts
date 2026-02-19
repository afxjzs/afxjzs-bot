// Use raw fetch instead of the QStash SDK for publishing.
// The SDK reads a QSTASH_URL env var that Vercel's Upstash integration can set
// with markdown formatting ([url](url)), breaking new URL() inside the SDK.
// Raw fetch sidesteps that entirely.

function getBaseUrl(): string {
  // Explicit override takes priority (set this in Vercel env vars for production)
  if (process.env.WEBHOOK_BASE_URL) return process.env.WEBHOOK_BASE_URL.replace(/\/$/, "");
  // VERCEL_URL is auto-set by Vercel (hostname only, no protocol)
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  return "http://localhost:3000";
}

export async function publishQuoteJob(payload: unknown): Promise<void> {
  const destination = `${getBaseUrl()}/api/process/quote`;
  const qstashUrl = `https://qstash.upstash.io/v2/publish/${destination}`;

  const res = await fetch(qstashUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.QSTASH_TOKEN}`,
      "Content-Type": "application/json",
      "Upstash-Retries": "3",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`QStash publish failed (${res.status}): ${err}`);
  }
}
