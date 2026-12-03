// Cloudflare Pages Function: POST /api/orders/<code>/checkout/payme — builds the Payme checkout
// link on the server (amount from D1 only). Logic: ../../../../lib/orders/handle-orders.ts.
import { handlePaymeCheckout, type OrdersFunctionEnv } from '../../../../lib/orders/handle-orders';

export const onRequest: PagesFunction<OrdersFunctionEnv, 'code'> = ({ request, env, params }) =>
  handlePaymeCheckout(
    request,
    env,
    { now: () => Date.now(), log: (line) => console.log(line) },
    params.code,
  );
