/**
 * Minimal server-side PDF renderer for transaction receipts (issue #370).
 *
 * Produces a single-page, text-only PDF using the built-in Helvetica font,
 * so no third-party dependency is required and output stays well under 500 KB.
 */
import type { ReceiptData } from "@/server/services/transaction-history.service";

/** Escapes characters that are special inside PDF literal strings and drops non-ASCII. */
function pdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function formatDate(date: Date | string | null | undefined): string {
  if (!date) return "-";
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? "-" : parsed.toISOString();
}

/** Extra fields used by the gift receipt (issue #716). */
export interface GiftReceiptExtras {
  occasion?: string | null;
  unlockAt?: Date | string | null;
}

/**
 * Renders a receipt as a tagged (accessible) PDF document.
 *
 * @param receipt - Receipt data returned by `generateReceiptData`.
 * @param extras - Optional gift-specific fields (occasion, unlock date).
 * @returns PDF file bytes.
 */
export function renderReceiptPdf(
  receipt: ReceiptData,
  extras: GiftReceiptExtras = {}
): Buffer {
  const lines: [string, string][] = [
    ["Gift ID", receipt.giftId],
    ["Amount (NGN)", String(receipt.amountNgn)],
    ["Amount (USDC)", receipt.amountUsdc],
    ["Sender", receipt.senderName || "-"],
    ["Recipient", receipt.recipientName || "-"],
    ["Occasion", extras.occasion || "-"],
    ["Unlock date", formatDate(extras.unlockAt)],
    ["Status", receipt.status],
    ["Payment provider", receipt.provider || "-"],
    ["Provider reference", receipt.providerReference || "-"],
    ["Stellar tx hash", receipt.stellarTxHash ?? "-"],
    ["Created at", formatDate(receipt.createdAt)],
    ["Completed at", formatDate(receipt.completedAt)],
  ];

  const title = "Lumigift Gift Receipt";
  const altText = `Lumigift receipt for gift ${receipt.giftId}: ${receipt.amountNgn} NGN (${receipt.amountUsdc} USDC) from ${receipt.senderName || "unknown sender"}`;

  // Marked content: /H1 for the title, /P for each field line.
  const body = [
    `/H1 <</MCID 0>> BDC`,
    `BT /F1 18 Tf 50 790 Td (${pdfText(title)}) Tj ET`,
    `EMC`,
    ...lines.map(
      ([label, value], i) =>
        `/P <</MCID ${i + 1}>> BDC\nBT /F1 10 Tf 50 ${750 - i * 22} Td (${pdfText(`${label}: ${value}`)}) Tj ET\nEMC`
    ),
  ].join("\n");

  // Structure elements: 1 = Document, 2 = H1, 3.. = P
  const structElems = [
    `<< /Type /StructElem /S /Document /P 6 0 R /K [7 0 R ${lines.map((_, i) => `${8 + i} 0 R`).join(" ")}] >>`,
    `<< /Type /StructElem /S /H1 /P 6 0 R /Pg 3 0 R /K 0 /Alt (${pdfText(title)}) >>`,
    ...lines.map(
      (_, i) =>
        `<< /Type /StructElem /S /P /P 6 0 R /Pg 3 0 R /K ${i + 1} /Alt (${pdfText(altText)}) >>`
    ),
  ];

  const objects = [
    // 1: Catalog
    "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot 6 0 R /MarkInfo << /Marked true >> /Lang (en-US) >>",
    // 2: Pages
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    // 3: Page
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /StructParents 0 /Tabs /S >>",
    // 4: Font
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    // 5: Content stream
    `<< /Length ${Buffer.byteLength(body, "latin1")} >>\nstream\n${body}\nendstream`,
    // 6: StructTreeRoot
    "<< /Type /StructTreeRoot /K [7 0 R] /ParentTree 20 0 R /ParentTreeNextKey 1 >>",
    // 7: Document struct elem
    structElems[0],
    // 8..: H1 + P struct elems
    ...structElems.slice(1),
    // ParentTree (numbering continues after struct elems)
    `<< /Nums [0 [${structElems.map((_, i) => `${7 + i} 0 R`).join(" ")}]] >>`,
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, "latin1");
}
