// Cloudflare Pages Function: POST /api/orders/<code>/checkout/click — builds the Click checkout
// link on the server (amount from D1 only). Logic: ../../../../lib/orders/handle-orders.ts.
import { handleClickCheckout, type OrdersFunctionEnv } from '../../../../lib/orders/handle-orders';

export const onRequest: PagesFunction<OrdersFunctionEnv, 'code'> = ({ request, env, params }) =>
  handleClickCheckout(
    request,
    env,
    { now: () => Date.now(), log: (line) => console.log(line) },
    params.code,
  );
