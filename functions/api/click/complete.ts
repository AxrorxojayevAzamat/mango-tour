// Cloudflare Pages Function: POST /api/click/complete — Click SHOP API, Complete step.
// URL registered in the Click merchant cabinet: https://mango-tour.pages.dev/api/click/complete
// Logic lives in ../../lib/click (unit-tested against a real D1 in Miniflare).
import { handleClick, type ClickFunctionEnv } from '../../lib/click/handle-click';

export const onRequest: PagesFunction<ClickFunctionEnv> = ({ request, env, waitUntil }) =>
  handleClick('complete', request, env, {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    log: (line) => console.log(line),
    waitUntil: (promise) => waitUntil(promise),
  });
