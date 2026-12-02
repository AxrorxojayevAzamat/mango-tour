import { describe, expect, it } from 'vitest';
import { parseCommand, parseInvoiceArgs } from './commands';

describe('parseCommand', () => {
  it('reads the four commands, with or without @botname, case-insensitively', () => {
    expect(parseCommand('/invoice 1000 Ali')).toEqual({ command: 'invoice', args: '1000 Ali' });
    expect(parseCommand('/invoice@MangoTourBot 1000 Ali', 'mangotourbot')).toEqual({
      command: 'invoice',
      args: '1000 Ali',
    });
    expect(parseCommand('  /HELP  ')).toEqual({ command: 'help', args: '' });
    expect(parseCommand('/invoices')).toEqual({ command: 'invoices', args: '' });
    expect(parseCommand('/cancel abcd2345')).toEqual({ command: 'cancel', args: 'abcd2345' });
    expect(parseCommand('/invoice\n1000 Ali\nizoh')).toEqual({
      command: 'invoice',
      args: '1000 Ali\nizoh',
    });
  });

  it('ignores other text, unknown commands and commands for other bots', () => {
    expect(parseCommand('salom')).toBeNull();
    expect(parseCommand('/start')).toBeNull();
    expect(parseCommand('/invoicex 1000 Ali')).toBeNull();
    expect(parseCommand('/help@OtherBot', 'MangoTourBot')).toBeNull();
    // Our username unknown: the addressee cannot be checked, the command is accepted.
    expect(parseCommand('/help@OtherBot')).toEqual({ command: 'help', args: '' });
  });
});

describe('parseInvoiceArgs', () => {
  it('splits amount, one-word name and comment (the documented example)', () => {
    expect(parseInvoiceArgs('4500000 Aliyev Samarqand-Buxoro, 2 kishi')).toEqual({
      ok: true,
      value: {
        amountUzs: 4_500_000,
        customerName: 'Aliyev',
        description: 'Samarqand-Buxoro, 2 kishi',
      },
    });
  });

  it('accepts "4 500 000" (also no-break spaces), 4.500.000 and 4,500,000', () => {
    for (const amount of ['4 500 000', '4 500 000', '4 500 000', '4.500.000', '4,500,000']) {
      expect(parseInvoiceArgs(`${amount} Aliyev`)).toEqual({
        ok: true,
        value: { amountUzs: 4_500_000, customerName: 'Aliyev', description: '' },
      });
    }
  });

  it('takes a quoted multi-word name', () => {
    for (const name of ['"Aliyev Vali"', '«Aliyev Vali»', '“Aliyev Vali”']) {
      expect(parseInvoiceArgs(`1 000 ${name} Buxoro turi`)).toEqual({
        ok: true,
        value: { amountUzs: 1000, customerName: 'Aliyev Vali', description: 'Buxoro turi' },
      });
    }
  });

  it('reports usage, amount and name errors', () => {
    expect(parseInvoiceArgs('')).toEqual({ ok: false, error: 'usage' });
    expect(parseInvoiceArgs('Aliyev 1000')).toEqual({ ok: false, error: 'amount' });
    expect(parseInvoiceArgs('4500.50 Aliyev')).toEqual({ ok: false, error: 'amount' });
    expect(parseInvoiceArgs('-1000 Aliyev')).toEqual({ ok: false, error: 'amount' });
    expect(parseInvoiceArgs('0 Aliyev')).toEqual({ ok: false, error: 'amount' });
    expect(parseInvoiceArgs('4500000')).toEqual({ ok: false, error: 'name' });
    expect(parseInvoiceArgs('4 500 000')).toEqual({ ok: false, error: 'name' });
    expect(parseInvoiceArgs('1000 ""')).toMatchObject({ ok: true }); // "" is just an odd name
  });
});
