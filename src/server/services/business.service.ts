/**
 * Business / corporate gifting service — issue #345
 *
 * Business accounts upload a CSV of recipients, pay for every gift with a
 * single Paystack charge, and can download a PDF invoice for accounting.
 */
import { randomUUID } from "crypto";
import pool from "@/lib/db";
import { initializePayment, ngnToKobo } from "@/lib/paystack";
import { serverConfig } from "@/server/config";
import { AppError, ERROR_CODES } from "@/server/errors";
import { createGiftSchema } from "@/types/schemas";
import { escrowClient } from "@/lib/stellar/escrow-client";

export const MAX_BULK_RECIPIENTS = 500;

/**
 * Maximum number of gift escrow instances that can be initialised in a single
 * `batch_initialize` contract call. Mirrors the on-chain limit.
 */
export const MAX_BATCH_INITIALIZE_SIZE = 20;

const REQUIRED_COLUMNS = ["recipientName", "recipientPhone", "amountNgn", "unlockAt"] as const;

export interface BulkGiftItem {
  recipientName: string;
  recipientPhone: string;
  amountNgn: number;
  unlockAt: string;
  message?: string;
}

export interface BulkGiftOrder {
  id: string;
  userId: string;
  paymentReference: string;
  totalNgn: number;
  items: BulkGiftItem[];
  status: string;
  createdAt: Date;
}

export interface CsvRowError {
  row: number;
  error: string;
}

export type BusinessApplicationStatus = "pending" | "approved" | "rejected";

export interface BusinessBillingInfo {
  billingName: string;
  address: string;
  city: string;
  country: string;
  taxId?: string;
}

export interface BusinessApplication {
  id: string;
  userId: string;
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  billingInfo: BusinessBillingInfo;
  status: BusinessApplicationStatus;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface BusinessApplicationRow {
  id: string;
  user_id: string;
  company_name: string;
  registration_number: string;
  contact_email: string;
  billing_info: BusinessBillingInfo;
  status: BusinessApplicationStatus;
  rejection_reason: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapBusinessApplication(row: BusinessApplicationRow): BusinessApplication {
  return {
    id: row.id,
    userId: row.user_id,
    companyName: row.company_name,
    registrationNumber: row.registration_number,
    contactEmail: row.contact_email,
    billingInfo: row.billing_info,
    status: row.status,
    rejectionReason: row.rejection_reason,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface SubmitBusinessApplicationInput {
  companyName: string;
  registrationNumber: string;
  contactEmail: string;
  billingInfo: BusinessBillingInfo;
}

/** Creates or updates the user's business application and assigns the business role. */
export async function submitBusinessApplication(
  userId: string,
  input: SubmitBusinessApplicationInput
): Promise<BusinessApplication> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE users SET role = 'business' WHERE id = $1", [userId]);
    const { rows } = await client.query<BusinessApplicationRow>(
      `INSERT INTO business_account_applications
         (user_id, company_name, registration_number, contact_email, billing_info)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET
         company_name = EXCLUDED.company_name,
         registration_number = EXCLUDED.registration_number,
         contact_email = EXCLUDED.contact_email,
         billing_info = EXCLUDED.billing_info,
         status = 'pending',
         rejection_reason = NULL,
         reviewed_by = NULL,
         reviewed_at = NULL,
         updated_at = NOW()
       RETURNING *`,
      [
        userId,
        input.companyName,
        input.registrationNumber,
        input.contactEmail,
        JSON.stringify(input.billingInfo),
      ]
    );
    await client.query("COMMIT");
    return mapBusinessApplication(rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Loads the authenticated user's business application. */
export async function getBusinessApplication(userId: string): Promise<BusinessApplication | null> {
  const { rows } = await pool.query<BusinessApplicationRow>(
    "SELECT * FROM business_account_applications WHERE user_id = $1",
    [userId]
  );
  return rows[0] ? mapBusinessApplication(rows[0]) : null;
}

/** Lists business applications for the admin review queue. */
export async function listBusinessApplications(): Promise<BusinessApplication[]> {
  const { rows } = await pool.query<BusinessApplicationRow>(
    "SELECT * FROM business_account_applications ORDER BY created_at DESC"
  );
  return rows.map(mapBusinessApplication);
}

/** Approves or rejects a pending application. */
export async function reviewBusinessApplication(
  applicationId: string,
  adminUserId: string,
  status: "approved" | "rejected",
  rejectionReason?: string
): Promise<BusinessApplication | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<BusinessApplicationRow>(
      `UPDATE business_account_applications
       SET status = $2,
           rejection_reason = $3,
           reviewed_by = $4,
           reviewed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING *`,
      [applicationId, status, status === "rejected" ? (rejectionReason ?? null) : null, adminUserId]
    );
    if (!rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }

    if (status === "approved") {
      await client.query("UPDATE users SET account_type = 'business' WHERE id = $1", [
        rows[0].user_id,
      ]);
    }

    await client.query("COMMIT");
    return mapBusinessApplication(rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Splits one CSV line, honouring double-quoted fields and `""` escapes. */
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses and validates a recipients CSV. The header row must contain
 * `recipientName,recipientPhone,amountNgn,unlockAt` and optionally `message`.
 */
export function parseRecipientsCsv(csv: string): { items: BulkGiftItem[]; errors: CsvRowError[] } {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length < 2) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "CSV must contain a header and at least one row",
      400
    );
  }
  if (lines.length - 1 > MAX_BULK_RECIPIENTS) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `CSV cannot contain more than ${MAX_BULK_RECIPIENTS} recipients`,
      400
    );
  }

  const header = parseCsvLine(lines[0]);
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `CSV is missing columns: ${missing.join(", ")}`,
      400
    );
  }

  const items: BulkGiftItem[] = [];
  const errors: CsvRowError[] = [];

  lines.slice(1).forEach((line, idx) => {
    const values = parseCsvLine(line);
    const raw = Object.fromEntries(header.map((h, i) => [h, values[i] ?? ""]));
    const parsed = createGiftSchema.safeParse({
      recipientName: raw.recipientName,
      recipientPhone: raw.recipientPhone,
      amountNgn: Number(raw.amountNgn),
      unlockAt: raw.unlockAt,
      message: raw.message || undefined,
      paymentProvider: "paystack",
    });
    if (!parsed.success) {
      errors.push({ row: idx + 2, error: parsed.error.issues[0]?.message ?? "Invalid row" });
      return;
    }
    const { recipientName, recipientPhone, amountNgn, unlockAt, message } = parsed.data;
    const businessMax = serverConfig.businessGiftLimits.maxAmountNgn;
    if (amountNgn > businessMax) {
      errors.push({
        row: idx + 2,
        error: `Maximum business gift amount is NGN ${businessMax.toLocaleString("en-NG")}`,
      });
      return;
    }
    items.push({ recipientName, recipientPhone, amountNgn, unlockAt, message });
  });

  return { items, errors };
}

/** Throws 403 unless the user has a business account. */
export async function assertBusinessAccount(userId: string): Promise<void> {
  const { rows } = await pool.query<{ account_type: string; status: string }>(
    `SELECT u.account_type, b.status
     FROM users u
     LEFT JOIN business_account_applications b ON b.user_id = u.id
     WHERE u.id = $1`,
    [userId]
  );
  if (rows[0]?.account_type !== "business" || rows[0]?.status !== "approved") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "A business account is required", 403);
  }
}

export interface BatchInitializeResult {
  /** Transaction hashes, one per submitted batch. */
  txHashes: string[];
  /** Number of gift instances successfully initialised. */
  initialized: number;
  /** Items that could not be initialised, with the reason. */
  failures: Array<{ index: number; item: BulkGiftItem; error: string }>;
}

/** Splits `items` into chunks of at most `size` elements. */
function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Initialises escrow instances for a bulk-gift order using the contract's
 * atomic `batch_initialize` entry point.
 *
 * Items are chunked into batches of at most `MAX_BATCH_INITIALIZE_SIZE` (20)
 * so each Stellar transaction stays within the contract's per-call limit.
 * A failure in one batch does not abort the remaining batches; the failed
 * items are reported in `failures` for partial-failure handling.
 */
export async function batchInitializeGifts(
  userId: string,
  items: BulkGiftItem[]
): Promise<BatchInitializeResult> {
  if (items.length === 0) {
    return { txHashes: [], initialized: 0, failures: [] };
  }

  const result: BatchInitializeResult = { txHashes: [], initialized: 0, failures: [] };
  const batches = chunk(items, MAX_BATCH_INITIALIZE_SIZE);

  for (let b = 0; b < batches.length; b++) {
    const batch = batches[b];
    const offset = b * MAX_BATCH_INITIALIZE_SIZE;
    try {
      const { txHash } = await escrowClient.batchInitialize({
        senderId: userId,
        gifts: batch.map((item) => ({
          recipientPhone: item.recipientPhone,
          amountNgn: item.amountNgn,
          unlockAt: item.unlockAt,
          message: item.message,
        })),
      });
      result.txHashes.push(txHash);
      result.initialized += batch.length;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Batch initialization failed";
      batch.forEach((item, i) => {
        result.failures.push({ index: offset + i, item, error: message });
      });
    }
  }

  return result;
}

/** Persists the order and initialises a single Paystack charge covering every recipient. */
export async function createBulkGiftOrder(
  userId: string,
  items: BulkGiftItem[]
): Promise<{ order: BulkGiftOrder; paymentUrl: string }> {
  const id = randomUUID();
  const paymentReference = `lumigift_bulk_${id}`;
  const totalNgn = items.reduce((sum, i) => sum + i.amountNgn, 0);

  const { rows } = await pool.query<{ created_at: Date }>(
    "INSERT INTO bulk_gift_orders (id, user_id, payment_reference, total_ngn, items) VALUES ($1, $2, $3, $4, $5) RETURNING created_at",
    [id, userId, paymentReference, totalNgn, JSON.stringify(items)]
  );

  const payment = await initializePayment({
    email: `${userId}@lumigift.app`, // placeholder; use real email from user record
    amountKobo: ngnToKobo(totalNgn),
    reference: paymentReference,
    callbackUrl: `${serverConfig.app.url}/api/payments/callback?bulkOrderId=${id}`,
    metadata: { bulkOrderId: id, senderId: userId, recipientCount: items.length },
  });

  return {
    order: {
      id,
      userId,
      paymentReference,
      totalNgn,
      items,
      status: "pending_payment",
      createdAt: rows[0].created_at,
    },
    paymentUrl: payment.authorizationUrl,
  };
}

export async function getBulkGiftOrder(userId: string, id: string): Promise<BulkGiftOrder | null> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    payment_reference: string;
    total_ngn: string;
    items: BulkGiftItem[];
    status: string;
    created_at: Date;
  }>("SELECT * FROM bulk_gift_orders WHERE id = $1 AND user_id = $2", [id, userId]);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    paymentReference: row.payment_reference,
    totalNgn: Number(row.total_ngn),
    items: row.items,
    status: row.status,
    createdAt: row.created_at,
  };
}

export interface CampaignSummary {
  id: string;
  paymentReference: string;
  status: string;
  recipientCount: number;
  totalNgn: number;
  /** NGN of gifts funded and initialised. Per-gift state is not recorded yet, so this is all-or-nothing per order. */
  totalDisbursedNgn: number;
  /** Gifts not yet funded. */
  pendingGifts: number;
  /** Not derivable until per-gift delivery and claim state is persisted; null until then. */
  deliveryRate: number | null;
  claimRate: number | null;
  createdAt: Date;
}

/** Builds the campaign dashboard summary for a bulk-gift order. */
export function summarizeCampaign(order: BulkGiftOrder): CampaignSummary {
  const paid = order.status === "paid";
  return {
    id: order.id,
    paymentReference: order.paymentReference,
    status: order.status,
    recipientCount: order.items.length,
    totalNgn: order.totalNgn,
    totalDisbursedNgn: paid ? order.totalNgn : 0,
    pendingGifts: paid ? 0 : order.items.length,
    deliveryRate: null,
    claimRate: null,
    createdAt: order.createdAt,
  };
}

/**
 * Loads an order for invoice download, enforcing that the requesting user owns it.
 * Throws 404 when the order does not exist and 403 when it belongs to someone else.
 */
export async function getBulkGiftOrderForInvoice(
  userId: string,
  id: string
): Promise<BulkGiftOrder> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    payment_reference: string;
    total_ngn: string;
    items: BulkGiftItem[];
    status: string;
    created_at: Date;
  }>("SELECT * FROM bulk_gift_orders WHERE id = $1", [id]);
  const row = rows[0];
  if (!row) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Bulk gift order not found", 404);
  }
  if (row.user_id !== userId) {
    throw new AppError(ERROR_CODES.FORBIDDEN, "You do not have access to this invoice", 403);
  }
  return {
    id: row.id,
    userId: row.user_id,
    paymentReference: row.payment_reference,
    totalNgn: Number(row.total_ngn),
    items: row.items,
    status: row.status,
    createdAt: row.created_at,
  };
}

/** Dedicated account manager contact shown to business accounts. */
export function getAccountManagerContact() {
  return {
    name: process.env.BUSINESS_ACCOUNT_MANAGER_NAME ?? "Lumigift Business Team",
    email: process.env.BUSINESS_ACCOUNT_MANAGER_EMAIL ?? "business@lumigift.app",
    phone: process.env.BUSINESS_ACCOUNT_MANAGER_PHONE ?? null,
  };
}

function escapePdfText(text: string): string {
  // Standard PDF fonts only cover Latin-1; replace anything else (e.g. ₦).
  return text
    .replace(/[^\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

export interface InvoicePdfOptions {
  /** Business name printed on the invoice; falls back to the app name. */
  businessName?: string;
  /** USDC equivalent of the order total. */
  totalUsdc?: number;
  /** VAT amount in NGN, if applicable. */
  vatNgn?: number;
}

/** Builds a minimal single-page PDF invoice (monospace Courier, no external dependency). */
export function generateInvoicePdf(order: BulkGiftOrder, options: InvoicePdfOptions = {}): Buffer {
  const fmt = (n: number) => `NGN ${n.toLocaleString("en-NG")}`;
  const businessName = options.businessName ?? serverConfig.app.name;
  const lines = [
    `${businessName} - Invoice`,
    "",
    `Invoice #: ${order.id}`,
    `Payment reference: ${order.paymentReference}`,
    `Date: ${order.createdAt.toISOString().slice(0, 10)}`,
    `Status: ${order.status}`,
    "",
    "Recipient                         Unlock date     Amount",
    ...order.items
      .slice(0, 40)
      .map(
        (i) =>
          `${i.recipientName.slice(0, 32).padEnd(34)}${i.unlockAt.slice(0, 10).padEnd(16)}${fmt(i.amountNgn)}`
      ),
    ...(order.items.length > 40 ? [`... and ${order.items.length - 40} more recipients`] : []),
    "",
    `Gift count: ${order.items.length}`,
    `Total: ${fmt(order.totalNgn)}`,
    ...(options.totalUsdc !== undefined
      ? [`Total USDC: ${options.totalUsdc.toFixed(2)} USDC`]
      : []),
    ...(options.vatNgn !== undefined ? [`VAT: ${fmt(options.vatNgn)}`] : []),
  ];

  const content = [
    "BT",
    "/F1 10 Tf",
    "12 TL",
    "50 800 Td",
    ...lines.map((l) => `(${escapePdfText(l)}) '`),
    "ET",
  ].join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(pdf, "latin1");
}
