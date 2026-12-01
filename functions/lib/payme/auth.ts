// Payme → merchant authentication: `Authorization: Basic base64(login:key)`, plus an optional
// source-IP allowlist. Neither the header nor the key is ever logged.
import type { PaymeEnv } from '../env';
import { timingSafeEqualStrings } from '../timing-safe';
import { PAYME_DEFAULT_LOGIN } from './protocol';

export interface PaymeAuthConfig {
  readonly login: string;
  readonly key: string;
  readonly allowedIps: ReadonlySet<string> | null;
}

/** null when the endpoint is not configured (missing key or merchant id). */
export function readPaymeAuthConfig(env: PaymeEnv): PaymeAuthConfig | null {
  const key = env.PAYME_KEY?.trim();
  const merchantId = env.PAYME_MERCHANT_ID?.trim();
  if (!key || !merchantId) return null;
  const ips = (env.PAYME_ALLOWED_IPS ?? '')
    .split(',')
    .map((ip) => ip.trim())
    .filter(Boolean);
  return {
    login: env.PAYME_LOGIN?.trim() || PAYME_DEFAULT_LOGIN,
    key,
    allowedIps: ips.length ? new Set(ips) : null,
  };
}

function decodeBasic(header: string | null): string | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? '');
  if (!match) return null;
  try {
    // Credentials are ASCII ("Paycom:<36-char key>"), so atob's Latin-1 output is exact.
    return atob(match[1]);
  } catch {
    return null;
  }
}

/** Constant-time check of the Basic Auth credentials. */
export async function isAuthorized(
  authorization: string | null,
  config: PaymeAuthConfig,
): Promise<boolean> {
  const credentials = decodeBasic(authorization);
  // Compare even when the header is malformed, so timing does not reveal which case it was.
  const ok = await timingSafeEqualStrings(credentials ?? '', `${config.login}:${config.key}`);
  return ok && credentials !== null;
}

export function isAllowedIp(ip: string | null, config: PaymeAuthConfig): boolean {
  return config.allowedIps === null || (ip !== null && config.allowedIps.has(ip));
}
