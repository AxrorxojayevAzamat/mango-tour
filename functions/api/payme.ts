// Cloudflare Pages Function: POST /api/payme — Payme Business Merchant API (JSON-RPC).
// Endpoint URL registered in the Payme cash desk: https://mango-tour.pages.dev/api/payme
// Logic lives in ../lib/payme (unit-tested against a real D1 in Miniflare).
import { handlePayme, type PaymeFunctionEnv } from '../lib/payme/handle-payme';

export const onRequest: PagesFunction<PaymeFunctionEnv> = ({ request, env, waitUntil }) =>
  handlePayme(request, env, {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    log: (line) => console.log(line),
    waitUntil: (promise) => waitUntil(promise),
  });
