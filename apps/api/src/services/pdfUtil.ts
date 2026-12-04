/**
 * Minimal PDF writer (v0.4.0).
 *
 * Builds a valid single-page PDF with uncompressed text streams from plain
 * text lines. Used only to generate clearly-labelled synthetic fixtures
 * (mock email attachments, test documents). It is not a general PDF
 * library: no images, no fonts beyond Helvetica, no compression.
 * `pdftotext` reads the output; the extractor tests rely on that.
 */
export function buildMinimalPdf(lines: string[]): Buffer {
  const escape = (s: string): string =>
    s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const contentLines = lines
    .map((line, i) => `BT /F1 11 Tf 56 ${740 - i * 16} Td (${escape(line)}) Tj ET`)
    .join('\n');
  const content = Buffer.from(contentLines, 'utf8');
  const objects: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'utf8'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'utf8'),
    Buffer.from(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
      'utf8',
    ),
    Buffer.from(
      '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      'utf8',
    ),
    Buffer.concat([
      Buffer.from(`5 0 obj\n<< /Length ${content.length} >>\nstream\n`, 'utf8'),
      content,
      Buffer.from('\nendstream\nendobj\n', 'utf8'),
    ]),
  ];
  let pdf = Buffer.from('%PDF-1.4\n', 'utf8');
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf = Buffer.concat([pdf, obj]);
  }
  const xrefAt = pdf.length;
  let xref = `xref\n0 6\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.concat([pdf, Buffer.from(xref, 'utf8')]);
}
