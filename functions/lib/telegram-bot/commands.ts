// Parsing of the managers' commands. Pure functions, no I/O.
import { parseUzsAmount } from '../../../src/app/core/payments/money';

export const BOT_COMMANDS = ['invoice', 'invoices', 'cancel', 'help'] as const;
export type BotCommand = (typeof BOT_COMMANDS)[number];

export interface ParsedCommand {
  readonly command: BotCommand;
  /** Everything after the command (and its @botname), trimmed; newlines kept. */
  readonly args: string;
}

const COMMAND = /^\/([A-Za-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?=\s|$)([\s\S]*)$/;

/**
 * `/invoice …`, `/invoice@MangoTourBot …` → { command, args }. A command addressed to another
 * bot (`/help@OtherBot`) is ignored when our username is known. Unknown commands → null.
 */
export function parseCommand(text: string, botUsername?: string): ParsedCommand | null {
  const match = COMMAND.exec(text.trim());
  if (!match) return null;
  const [, name, addressee, rest] = match;
  if (addressee && botUsername && addressee.toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }
  const command = name.toLowerCase() as BotCommand;
  if (!BOT_COMMANDS.includes(command)) return null;
  return { command, args: rest.trim() };
}

export interface InvoiceRequest {
  readonly amountUzs: number;
  readonly customerName: string;
  readonly description: string;
}

export type InvoiceParseError = 'usage' | 'amount' | 'name';

// "4 500 000" with regular, no-break or narrow no-break spaces between groups of three.
const SPACED_AMOUNT = /^\d{1,3}(?:[   ]\d{3})+(?=\s|$)/;
// A multi-word customer name can be quoted: "Aliyev Vali", «Aliyev Vali», “Aliyev Vali”.
const QUOTED_NAME = /^(?:"([^"]+)"|«([^»]+)»|“([^”]+)”)/;

/**
 * `/invoice <amount in so'm> <customer name> [comment]`, e.g.
 * `/invoice 4 500 000 Aliyev Samarqand-Buxoro, 2 kishi` → 4 500 000 so'm, "Aliyev",
 * "Samarqand-Buxoro, 2 kishi". The name is one word, or a quoted phrase; the rest is the comment.
 * Limits (min/max, lengths) are checked later by the same rules as every other invoice.
 */
export function parseInvoiceArgs(
  args: string,
): { ok: true; value: InvoiceRequest } | { ok: false; error: InvoiceParseError } {
  const text = args.trim();
  if (!text) return { ok: false, error: 'usage' };

  const amountText = SPACED_AMOUNT.exec(text)?.[0] ?? text.split(/\s+/, 1)[0];
  const amountUzs = parseUzsAmount(amountText);
  if (amountUzs === null) return { ok: false, error: 'amount' };

  const afterAmount = text.slice(amountText.length).trim();
  if (!afterAmount) return { ok: false, error: 'name' };
  const quoted = QUOTED_NAME.exec(afterAmount);
  const nameText = quoted ? quoted[0] : afterAmount.split(/\s+/, 1)[0];
  const customerName = (quoted ? (quoted[1] ?? quoted[2] ?? quoted[3]) : nameText).trim();
  if (!customerName) return { ok: false, error: 'name' };

  return {
    ok: true,
    value: { amountUzs, customerName, description: afterAmount.slice(nameText.length).trim() },
  };
}
