// Cloudflare Pages Function: GET /api/orders/<code> — the pay page reads an invoice's public
// fields (code, description, amount, status). Logic: ../../lib/orders/handle-orders.ts.
import { handleOrderGet, type OrdersFunctionEnv } from '../../lib/orders/handle-orders';

export const onRequest: PagesFunction<OrdersFunctionEnv, 'code'> = ({ request, env, params }) =>
  handleOrderGet(
    request,
    env,
    { now: () => Date.now(), log: (line) => console.log(line) },
    params.code,
  );
