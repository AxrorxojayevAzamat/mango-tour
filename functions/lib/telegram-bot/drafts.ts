// /invoice previews (migrations/d1/0002_invoice_drafts.sql). A draft is decided exactly once,
// by its initiator: the decision is a single conditional UPDATE, so two taps (or two managers)
// racing on the same button cannot both win.

/** A preview button stops working after this long; the manager simply sends /invoice again. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** Decided or abandoned drafts are deleted after this long (housekeeping on each new draft). */
export const DRAFT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export type DraftStatus = 'pending' | 'confirmed' | 'rejected' | 'failed';

export interface InvoiceDraft {
  readonly id: string;
  readonly chatId: string;
  readonly initiatorId: number;
  readonly initiatorName: string;
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description: string;
  readonly status: DraftStatus;
  readonly orderId: number | null;
  readonly createdAt: number;
  readonly decidedAt: number | null;
}

interface DraftRow {
  id: string;
  chat_id: string;
  initiator_id: number;
  initiator_name: string;
  amount_tiyin: number;
  customer_name: string;
  description: string;
  status: DraftStatus;
  order_id: number | null;
  created_at: number;
  decided_at: number | null;
}

const rowToDraft = (row: DraftRow): InvoiceDraft => ({
  id: row.id,
  chatId: row.chat_id,
  initiatorId: row.initiator_id,
  initiatorName: row.initiator_name,
  amountTiyin: row.amount_tiyin,
  customerName: row.customer_name,
  description: row.description,
  status: row.status,
  orderId: row.order_id,
  createdAt: row.created_at,
  decidedAt: row.decided_at,
});

/** 16 random bytes, base64url (22 chars) — short enough for callback_data (≤ 64 bytes). */
export function newDraftId(randomBytes: (n: number) => Uint8Array): string {
  let binary = '';
  for (const byte of randomBytes(16)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const DRAFT_ID = /^[A-Za-z0-9_-]{22}$/;

export interface NewDraft {
  readonly id: string;
  readonly chatId: string;
  readonly initiatorId: number;
  readonly initiatorName: string;
  readonly amountTiyin: number;
  readonly customerName: string;
  readonly description: string;
}

export async function insertDraft(db: D1Database, draft: NewDraft, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM invoice_drafts WHERE created_at < ?').bind(now - DRAFT_RETENTION_MS),
    db
      .prepare(
        'INSERT INTO invoice_drafts (id, chat_id, initiator_id, initiator_name, amount_tiyin, ' +
          'customer_name, description, status, created_at) ' +
          "VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)",
      )
      .bind(
        draft.id,
        draft.chatId,
        draft.initiatorId,
        draft.initiatorName,
        draft.amountTiyin,
        draft.customerName,
        draft.description,
        now,
      ),
  ]);
}

export async function findDraft(db: D1Database, id: string): Promise<InvoiceDraft | null> {
  const row = await db
    .prepare('SELECT * FROM invoice_drafts WHERE id = ?')
    .bind(id)
    .first<DraftRow>();
  return row ? rowToDraft(row) : null;
}

export type ClaimResult =
  | { readonly ok: true; readonly draft: InvoiceDraft }
  | {
      readonly ok: false;
      readonly reason: 'not_found' | 'not_initiator' | 'already_decided' | 'stale';
      readonly draft: InvoiceDraft | null;
    };

/**
 * pending → confirmed | rejected, only by the initiator, only once, only while fresh.
 * On failure, says why (from a re-read), so the button can answer precisely.
 */
export async function claimDraft(
  db: D1Database,
  id: string,
  userId: number,
  decision: 'confirmed' | 'rejected',
  now: number,
): Promise<ClaimResult> {
  const row = await db
    .prepare(
      'UPDATE invoice_drafts SET status = ?, decided_at = ? ' +
        "WHERE id = ? AND status = 'pending' AND initiator_id = ? AND created_at > ? RETURNING *",
    )
    .bind(decision, now, id, userId, now - DRAFT_TTL_MS)
    .first<DraftRow>();
  if (row) return { ok: true, draft: rowToDraft(row) };

  const draft = await findDraft(db, id);
  if (!draft) return { ok: false, reason: 'not_found', draft };
  if (draft.initiatorId !== userId) return { ok: false, reason: 'not_initiator', draft };
  if (draft.status !== 'pending') return { ok: false, reason: 'already_decided', draft };
  return { ok: false, reason: 'stale', draft };
}

/** After a confirmed draft: record the created order, or mark the draft failed. */
export async function settleDraft(
  db: D1Database,
  id: string,
  outcome: { orderId: number } | 'failed',
): Promise<void> {
  if (outcome === 'failed') {
    await db.prepare("UPDATE invoice_drafts SET status = 'failed' WHERE id = ?").bind(id).run();
  } else {
    await db
      .prepare('UPDATE invoice_drafts SET order_id = ? WHERE id = ?')
      .bind(outcome.orderId, id)
      .run();
  }
}
