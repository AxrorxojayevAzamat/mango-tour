/** A fixed-window counter: at most `max` hits per key per `windowSeconds`. */
export interface RateLimitRule {
  /** KV key prefix — one per protected action. */
  readonly prefix: string;
  readonly max: number;
  readonly windowSeconds: number;
}

/** At most 5 accepted leads per IP per 10 minutes. */
export const RATE_LIMIT = { prefix: 'lead-rl', maxLeads: 5, windowSeconds: 600 } as const;
const LEAD_RULE: RateLimitRule = {
  prefix: RATE_LIMIT.prefix,
  max: RATE_LIMIT.maxLeads,
  windowSeconds: RATE_LIMIT.windowSeconds,
};

/** KV stores a hash of the IP, never the IP itself. */
async function keyFor(rule: RateLimitRule, ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${rule.prefix}:${hex.slice(0, 32)}`;
}

async function used(kv: KVNamespace, key: string): Promise<number> {
  return Number((await kv.get(key)) ?? 0) || 0;
}

/** True when the IP has already used up its window (does not count anything). */
export async function isRateLimited(
  kv: KVNamespace,
  ip: string,
  rule: RateLimitRule,
): Promise<boolean> {
  return (await used(kv, await keyFor(rule, ip))) >= rule.max;
}

/** Counts one hit for the IP. */
export async function recordRateLimitHit(
  kv: KVNamespace,
  ip: string,
  rule: RateLimitRule,
): Promise<void> {
  const key = await keyFor(rule, ip);
  await kv.put(key, String((await used(kv, key)) + 1), { expirationTtl: rule.windowSeconds });
}

/**
 * Simple fixed-window counter in KV. KV is eventually consistent, so this is a soft limit —
 * good enough to stop a script hammering an endpoint; Turnstile / auth are the real defence.
 * Returns true when the request may proceed (and counts it).
 */
export async function takeRateLimitSlot(
  kv: KVNamespace,
  ip: string,
  rule: RateLimitRule = LEAD_RULE,
): Promise<boolean> {
  const key = await keyFor(rule, ip);
  const count = await used(kv, key);
  if (count >= rule.max) return false;
  await kv.put(key, String(count + 1), { expirationTtl: rule.windowSeconds });
  return true;
}
