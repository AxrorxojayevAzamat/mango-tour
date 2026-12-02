// Test harness for POST /api/payme: a fake clock, captured logs / Telegram calls / waitUntil
// promises, and a JSON-RPC client that talks to handlePayme the way Payme does (Basic Auth,
// from one of Payme's documented IPs). Shared by handle-payme.test.ts and the sandbox scenarios.
import { expect, vi } from 'vitest';
import { createOrder, type Order } from '../lib/orders/repository';
import { handlePayme, type PaymeDeps, type PaymeFunctionEnv } from '../lib/payme/handle-payme';

export const SITE = 'https://mango-tour.pages.dev';
export const KEY = 'Sandbox-Key-0123456789abcdefghijklmn';
export const AUTH = `Basic ${btoa(`Paycom:${KEY}`)}`;
export const PAYME_IP = '185.234.113.7';
export const DAY = 24 * 60 * 60 * 1000;
export const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
export const AMOUNT = 450_000_000; // 4 500 000 so'm
export const CODE = 'ABCD2345';
export const TX = '5305e3bab097f420a62ced0b';
export const TX2 = '5305e3bab097f420a62ced0c';

/** In-memory stand-in for a KV namespace (only what the rate limiter uses). */
export function fakeKv(): KVNamespace {
  const store = new Map<string, string>();
  return {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => void store.set(key, value),
  } as unknown as KVNamespace;
}

export type RpcBody = {
  id: number | string | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: Record<string, string>; data?: string };
};

export interface SendInit {
  method?: string;
  headers?: Record<string, string>;
  raw?: string;
}

export interface PaymeHarness {
  env: PaymeFunctionEnv;
  deps: PaymeDeps;
  logs: string[];
  telegram: { text: string; chat_id: string }[];
  pending: Promise<unknown>[];
  telegramOk: boolean;
  setNow(ms: number): void;
  /** One HTTP request to the endpoint; asserts the transport contract (200 + JSON). */
  send(body: unknown, init?: SendInit): Promise<RpcBody>;
  rpc(method: string, params: Record<string, unknown>, init?: SendInit): Promise<RpcBody>;
}

export function createPaymeHarness(db: D1Database): PaymeHarness {
  let now = T0;
  let rpcId = 1000;
  const h: PaymeHarness = {
    env: {
      PAYME_KEY: KEY,
      PAYME_MERCHANT_ID: 'merchant-id',
      DB: db,
      LEAD_RATE_LIMIT: fakeKv(),
      TELEGRAM_BOT_TOKEN: 'bot-token',
      TELEGRAM_CHAT_ID: '-1001',
    },
    logs: [],
    telegram: [],
    pending: [],
    telegramOk: true,
    setNow: (ms) => void (now = ms),
    deps: {
      now: () => now,
      log: (line) => void h.logs.push(line),
      waitUntil: (promise) => void h.pending.push(promise),
      fetch: vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        h.telegram.push(JSON.parse(String(init?.body)));
        return h.telegramOk
          ? Response.json({ ok: true })
          : Response.json({ ok: false }, { status: 500 });
      }) as unknown as typeof fetch,
    },
    async send(body, init = {}) {
      const method = init.method ?? 'POST';
      const request = new Request(`${SITE}/api/payme`, {
        method,
        headers: {
          'content-type': 'application/json; charset=UTF-8',
          authorization: AUTH,
          'cf-connecting-ip': PAYME_IP,
          ...init.headers,
        },
        body: method === 'GET' ? undefined : (init.raw ?? JSON.stringify(body)),
      });
      const response = await handlePayme(request, h.env, h.deps);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toMatch(/application\/json/);
      return response.json();
    },
    rpc: (method, params, init) => h.send({ method, params, id: ++rpcId }, init),
  };
  return h;
}

/** A pending invoice with a chosen code (the random bytes are derived from it). */
export async function createTestOrder(
  db: D1Database,
  code = CODE,
  overrides: { amountTiyin?: number; customerName?: string; now?: number } = {},
): Promise<Order> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const result = await createOrder(
    db,
    {
      amountTiyin: overrides.amountTiyin ?? AMOUNT,
      customerName: overrides.customerName ?? 'Aliyev <b>',
      description: 'Samarqand turi',
      createdById: 1,
      createdByName: 'Menejer',
    },
    {
      config: { minTiyin: 100, maxTiyin: 10_000_000_000, ttlMs: 3 * DAY },
      now: overrides.now ?? T0,
      randomBytes: () => Uint8Array.from([...code].map((ch) => alphabet.indexOf(ch))),
    },
  );
  if (!result.ok) throw new Error(`test order ${code} was not created`);
  return result.order;
}

export const errorCode = (body: RpcBody): number | undefined => body.error?.code;
