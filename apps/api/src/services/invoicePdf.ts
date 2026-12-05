/**
 * Invoice PDF generation (v0.6.3).
 *
 * A dependency-free multi-page PDF writer, built on the same technique
 * as `pdfUtil.buildMinimalPdf` (uncompressed text streams, Helvetica /
 * Helvetica-Bold). The PDF is generated on demand from the invoice and
 * its line items — nothing is stored — so it can never drift from the
 * invoice it prints. Totals printed are the invoice totals; the writer
 * never computes money of its own.
 */

export interface PdfLine {
  text: string;
  bold?: boolean;
  size?: number;
  align?: 'left' | 'right';
}

export interface InvoicePdfInput {
  organizationName: string;
  invoiceNumber: string;
  status: string;
  loadNumber: string | null;
  rateConfirmationNumber: string | null;
  billToName: string | null;
  issueDate: string | null;
  dueDate: string | null;
  currency: string;
  lineItems: Array<{ description: string; category: string; amountCents: number }>;
  lineHaulCents: number;
  fuelSurchargeCents: number;
  accessorialCents: number;
  totalCents: number;
  headerText: string | null;
  footerText: string | null;
  paymentInstructions: string | null;
  notes: string | null;
  templateName: string;
}

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 56;
const TOP = 740;
const BOTTOM = 60;
const LEADING = 16;

function escapePdfText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function money(cents: number, currency: string): string {
  return `${currency} ${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = (current + ' ' + word).trim();
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [''];
}

/** Build the printable lines for one invoice (header, items, totals, footer). */
export function invoicePdfLines(input: InvoicePdfInput): PdfLine[] {
  const lines: PdfLine[] = [];
  lines.push({ text: input.organizationName, bold: true, size: 14 });
  if (input.headerText) for (const l of wrapText(input.headerText, 95)) lines.push({ text: l });
  lines.push({ text: '' });
  lines.push({ text: `INVOICE ${input.invoiceNumber}`, bold: true, size: 13 });
  if (input.status === 'draft' || input.status === 'pending_approval')
    lines.push({ text: 'DRAFT — NOT YET APPROVED', bold: true });
  lines.push({ text: '' });
  if (input.billToName) lines.push({ text: `Bill to: ${input.billToName}` });
  if (input.loadNumber) lines.push({ text: `Load: ${input.loadNumber}` });
  if (input.rateConfirmationNumber)
    lines.push({ text: `Rate confirmation: ${input.rateConfirmationNumber}` });
  if (input.issueDate) lines.push({ text: `Issue date: ${input.issueDate}` });
  if (input.dueDate) lines.push({ text: `Due date: ${input.dueDate}` });
  lines.push({ text: '' });
  lines.push({ text: 'Description', bold: true });
  for (const item of input.lineItems) {
    for (const l of wrapText(`${item.description} (${item.category})`, 70))
      lines.push({ text: l });
    lines.push({
      text: money(item.amountCents, input.currency),
      align: 'right',
    });
  }
  lines.push({ text: '' });
  lines.push({ text: `Line haul: ${money(input.lineHaulCents, input.currency)}`, align: 'right' });
  lines.push({
    text: `Fuel surcharge: ${money(input.fuelSurchargeCents, input.currency)}`,
    align: 'right',
  });
  lines.push({
    text: `Accessorials: ${money(input.accessorialCents, input.currency)}`,
    align: 'right',
  });
  lines.push({ text: `Total due: ${money(input.totalCents, input.currency)}`, bold: true, align: 'right' });
  lines.push({ text: '' });
  if (input.paymentInstructions)
    for (const l of wrapText(`Payment: ${input.paymentInstructions}`, 95))
      lines.push({ text: l });
  if (input.notes)
    for (const l of wrapText(input.notes, 95)) lines.push({ text: l });
  if (input.footerText)
    for (const l of wrapText(input.footerText, 95)) lines.push({ text: l });
  return lines;
}

/** Render lines into a multi-page PDF. Returns the bytes and page count. */
export function buildInvoicePdf(input: InvoicePdfInput): { pdf: Buffer; pages: number } {
  const lines = invoicePdfLines(input);
  const perPage = Math.floor((TOP - BOTTOM) / LEADING);
  const pages: PdfLine[][] = [];
  for (let i = 0; i < lines.length; i += perPage) pages.push(lines.slice(i, i + perPage));
  if (pages.length === 0) pages.push([]);

  const objects: Buffer[] = [];
  const pageCount = pages.length;
  // 1: catalog, 2: pages, 3..: page objects, then fonts, then content streams.
  const firstPageObj = 3;
  const fontRegularObj = firstPageObj + pageCount;
  const fontBoldObj = fontRegularObj + 1;
  const firstContentObj = fontBoldObj + 1;

  objects.push(
    Buffer.from(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`, 'utf8'),
  );
  const kids = pages.map((_, i) => `${firstPageObj + i} 0 R`).join(' ');
  objects.push(
    Buffer.from(
      `2 0 obj\n<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>\nendobj\n`,
      'utf8',
    ),
  );
  pages.forEach((_, i) => {
    objects.push(
      Buffer.from(
        `${firstPageObj + i} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 ${fontRegularObj} 0 R /F2 ${fontBoldObj} 0 R >> >> /Contents ${firstContentObj + i} 0 R >>\nendobj\n`,
        'utf8',
      ),
    );
  });
  objects.push(
    Buffer.from(
      `${fontRegularObj} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
      'utf8',
    ),
  );
  objects.push(
    Buffer.from(
      `${fontBoldObj} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n`,
      'utf8',
    ),
  );
  pages.forEach((pageLines, pageIndex) => {
    const parts: string[] = [];
    pageLines.forEach((line, i) => {
      if (!line.text) return;
      const y = TOP - i * LEADING;
      const font = line.bold ? '/F2' : '/F1';
      const size = line.size ?? 11;
      // Right-aligned lines are placed by estimating Helvetica width at
      // ~0.55em per character; exact metrics do not matter for a
      // printable invoice, and pdftotext still reads the text in order.
      const x = line.align === 'right' ? PAGE_WIDTH - MARGIN - line.text.length * size * 0.5 : MARGIN;
      parts.push(
        `BT ${font} ${size} Tf ${x.toFixed(1)} ${y} Td (${escapePdfText(line.text)}) Tj ET`,
      );
    });
    parts.push(
      `BT /F1 9 Tf ${MARGIN} 40 Td (Page ${pageIndex + 1} of ${pageCount} — ${escapePdfText(input.invoiceNumber)}) Tj ET`,
    );
    const content = Buffer.from(parts.join('\n'), 'utf8');
    objects.push(
      Buffer.concat([
        Buffer.from(
          `${firstContentObj + pageIndex} 0 obj\n<< /Length ${content.length} >>\nstream\n`,
          'utf8',
        ),
        content,
        Buffer.from('\nendstream\nendobj\n', 'utf8'),
      ]),
    );
  });

  let pdf = Buffer.from('%PDF-1.4\n', 'utf8');
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, obj]);
  }
  const xrefAt = pdf.length;
  const totalObjects = objects.length + 1;
  let xref = `xref\n0 ${totalObjects}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return { pdf: Buffer.concat([pdf, Buffer.from(xref, 'utf8')]), pages: pageCount };
}
