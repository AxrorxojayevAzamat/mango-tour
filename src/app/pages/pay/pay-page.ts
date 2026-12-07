import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  InjectionToken,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
} from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import type { SiteContent } from '../../../content/content.model';
import { SITE_CONFIG } from '../../../content/site-config';
import { PUBLIC_ENV } from '../../core/config/public-env.generated';
import { fill } from '../../core/i18n/fill';
import type { Lang } from '../../core/i18n/languages';
import { formatUzs } from '../../core/payments/money';
import {
  checkoutUrl,
  orderUrl,
  type CheckoutApiResponse,
  type CheckoutRequest,
  type OrderApiResponse,
} from '../../core/payments/order-api';
import { normalizeOrderCode } from '../../core/payments/order-code';
import type { OrderPublicView, PaymentProvider } from '../../core/payments/order-status';
import { LangSwitcher } from '../../sections/lang-switcher/lang-switcher';

export type PayView = 'loading' | 'ready' | 'paid' | 'cancelled' | 'expired' | 'notFound' | 'error';
type CheckoutProblem = 'paymentInProgress' | 'rateLimited' | 'unavailable';

/** Status polling after the customer comes back from the payment page. */
export const PAY_POLLING = {
  intervalMs: 3_000,
  /** 40 × 3 s = 2 minutes; Payme normally confirms within seconds. */
  maxAttempts: 40,
  /** A checkout started longer ago than this is not "just came back from Payme". */
  returnWindowMs: 30 * 60 * 1000,
} as const;

/** Brand names are not translated. */
const PROVIDER_NAMES: Record<PaymentProvider, string> = { payme: 'Payme', click: 'Click' };

const REQUEST_TIMEOUT_MS = 15_000;
const STORAGE_PREFIX = 'mango-pay:';

/** Leaves the site for the provider's checkout page. Replaced in tests. */
export const PAY_NAVIGATE = new InjectionToken<(url: string) => void>('PAY_NAVIGATE', {
  providedIn: 'root',
  factory: () => {
    const view = inject(DOCUMENT).defaultView;
    return (url: string) => view?.location.assign(url);
  },
});

/** Public build flag CLICK_ENABLED (scripts/env.mjs); a token so tests can flip it. */
export const PAY_CLICK_ENABLED = new InjectionToken<boolean>('PAY_CLICK_ENABLED', {
  providedIn: 'root',
  factory: () => PUBLIC_ENV.clickEnabled,
});

/**
 * Invoice pay page `/:lang/pay/:code`. Rendered in the browser only (invoices are created at
 * runtime); data from GET /api/orders/<code>; the checkout link comes from the server
 * (POST /api/orders/<code>/checkout/<payme|click>), which takes the amount from the database.
 */
@Component({
  selector: 'app-pay-page',
  imports: [LangSwitcher, NgOptimizedImage],
  templateUrl: './pay-page.html',
  styleUrl: './pay-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PayPage {
  /** Bound from the route params (validated by `langMatchGuard`). */
  readonly lang = input.required<Lang>();
  readonly code = input.required<string>();
  /** Bound from `payContentResolver`. */
  readonly content = input.required<SiteContent>();

  private readonly document = inject(DOCUMENT);
  private readonly navigate = inject(PAY_NAVIGATE);

  protected readonly config = SITE_CONFIG;
  protected readonly clickEnabled = inject(PAY_CLICK_ENABLED);

  /** Upper-case code, or null when the URL cannot be an invoice number. */
  protected readonly orderCode = computed(() => normalizeOrderCode(this.code()));
  protected readonly view = signal<PayView>('loading');
  protected readonly order = signal<OrderPublicView | null>(null);
  protected readonly checking = signal(false);
  protected readonly checkingTimedOut = signal(false);
  protected readonly redirecting = signal<PaymentProvider | null>(null);
  protected readonly problem = signal<CheckoutProblem | null>(null);

  protected readonly amount = computed(() => {
    const order = this.order();
    if (!order) return '';
    return fill(this.content().pay.amount, { amount: formatUzs(order.amountTiyin, ' ') });
  });
  /** Title + text of a final or failed state; null while loading / ready to pay. */
  protected readonly stateText = computed(() => {
    const view = this.view();
    return view === 'loading' || view === 'ready' ? null : this.content().pay.states[view];
  });
  protected readonly showDetails = computed(() =>
    ['ready', 'paid', 'cancelled', 'expired'].includes(this.view()),
  );
  /** "Opening Payme…" / "Opening Click…" while the browser leaves for the checkout. */
  protected readonly redirectingText = computed(() => {
    const provider = this.redirecting();
    return provider
      ? fill(this.content().pay.redirecting, { provider: PROVIDER_NAMES[provider] })
      : '';
  });
  protected readonly switcherPath = computed(() => ['pay', this.orderCode() ?? this.code()]);

  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private pollAttempts = 0;
  /** Ignores answers that arrive after the page moved on to another code. */
  private generation = 0;

  constructor() {
    effect(() => {
      const code = this.orderCode();
      untracked(() => void this.start(code));
    });

    // Back button from Payme may restore this page from the bfcache: refresh the status.
    const view = this.document.defaultView;
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      this.redirecting.set(null);
      void this.start(this.orderCode());
    };
    view?.addEventListener('pageshow', onPageShow);
    inject(DestroyRef).onDestroy(() => {
      view?.removeEventListener('pageshow', onPageShow);
      this.stopPolling();
      this.generation++;
    });
  }

  protected async pay(provider: PaymentProvider): Promise<void> {
    const code = this.orderCode();
    if (!code || this.redirecting()) return;
    this.problem.set(null);
    this.redirecting.set(provider);

    const body: CheckoutRequest = { lang: this.lang() };
    let response: CheckoutApiResponse;
    try {
      const res = await fetch(checkoutUrl(code, provider), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      response = (await res.json()) as CheckoutApiResponse;
    } catch {
      response = { ok: false, error: 'server_error' };
    }

    if (response.ok) {
      this.rememberCheckout(code);
      this.navigate(response.url); // `redirecting` stays on until the browser leaves
      return;
    }
    this.redirecting.set(null);
    switch (response.error) {
      case 'not_payable':
        if (response.status && this.order()) {
          this.show({ ...this.order()!, status: response.status });
        } else void this.start(code);
        return;
      case 'not_found':
        this.view.set('notFound');
        return;
      case 'payment_in_progress':
        this.problem.set('paymentInProgress');
        return;
      case 'rate_limited':
        this.problem.set('rateLimited');
        return;
      default:
        this.problem.set('unavailable');
    }
  }

  protected retry(): void {
    void this.start(this.orderCode());
  }

  // ---------------------------------------------------------------- loading and polling

  private async start(code: string | null): Promise<void> {
    this.stopPolling();
    const generation = ++this.generation;
    this.problem.set(null);
    this.checking.set(false);
    this.checkingTimedOut.set(false);
    this.pollAttempts = 0;
    if (!code) {
      this.order.set(null);
      this.view.set('notFound');
      return;
    }
    this.view.set('loading');
    const result = await this.fetchOrder(code);
    if (generation !== this.generation) return;
    if (result === 'notFound') {
      this.order.set(null);
      this.view.set('notFound');
    } else if (result === 'error') {
      this.view.set('error');
    } else {
      this.show(result);
      if (result.status === 'pending' && this.cameBackFromCheckout(code)) {
        this.checking.set(true);
        this.schedulePoll(code, generation);
      }
    }
  }

  private show(order: OrderPublicView): void {
    this.order.set(order);
    this.view.set(order.status === 'pending' ? 'ready' : order.status);
    if (order.status !== 'pending') {
      this.checking.set(false);
      this.forgetCheckout(order.code);
    }
  }

  private schedulePoll(code: string, generation: number): void {
    this.pollTimer = setTimeout(async () => {
      this.pollAttempts++;
      const result = await this.fetchOrder(code);
      if (generation !== this.generation) return;
      if (typeof result === 'object' && result.status !== 'pending') {
        this.show(result);
        return;
      }
      if (this.pollAttempts >= PAY_POLLING.maxAttempts) {
        this.checking.set(false);
        this.checkingTimedOut.set(true);
        this.forgetCheckout(code);
        return;
      }
      this.schedulePoll(code, generation); // network hiccups do not stop polling
    }, PAY_POLLING.intervalMs);
  }

  private stopPolling(): void {
    clearTimeout(this.pollTimer);
    this.pollTimer = undefined;
  }

  private async fetchOrder(code: string): Promise<OrderPublicView | 'notFound' | 'error'> {
    try {
      const res = await fetch(orderUrl(code), {
        headers: { accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = (await res.json()) as OrderApiResponse;
      if (body.ok) return body.order;
      return body.error === 'not_found' ? 'notFound' : 'error';
    } catch {
      return 'error';
    }
  }

  // ------------------------------------------------- "came back from Payme" marker (per tab)

  private storage(): Storage | null {
    try {
      return this.document.defaultView?.sessionStorage ?? null;
    } catch {
      return null; // storage blocked: the page still works, it just does not poll
    }
  }

  private rememberCheckout(code: string): void {
    try {
      this.storage()?.setItem(STORAGE_PREFIX + code, String(Date.now()));
    } catch {
      /* quota / privacy mode */
    }
  }

  private forgetCheckout(code: string): void {
    try {
      this.storage()?.removeItem(STORAGE_PREFIX + code);
    } catch {
      /* ignore */
    }
  }

  private cameBackFromCheckout(code: string): boolean {
    let startedAt = NaN;
    try {
      startedAt = Number(this.storage()?.getItem(STORAGE_PREFIX + code));
    } catch {
      return false;
    }
    return startedAt > 0 && Date.now() - startedAt < PAY_POLLING.returnWindowMs;
  }
}
