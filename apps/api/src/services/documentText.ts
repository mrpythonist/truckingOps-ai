import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ApiError } from '../errors';
import { MAX_ATTACHMENT_BYTES } from './emailSyncService';

/**
 * Document text extraction (v0.4.1).
 *
 * Real tools, no fakes: PDFs go through `pdftotext` (poppler), images
 * through `tesseract` OCR (both installed on this VM and verified on the
 * synthetic fixtures), plain text passes through. Anything else is an
 * honest unsupported-attachment error — the pipeline records an
 * extraction failure instead of inventing text.
 *
 * OCR output is normalized for the most common single-character confusions
 * (`Ibs` → `lbs`) before extraction; the raw OCR text is preserved in the
 * extraction record for audit.
 */

export class UnsupportedDocumentError extends Error {
  readonly mimeType: string;

  constructor(mimeType: string) {
    super(`Unsupported attachment type: ${mimeType || 'unknown'}`);
    this.mimeType = mimeType;
  }
}

export class EmptyDocumentError extends Error {
  constructor() {
    super('No readable text was extracted from the document');
  }
}

const SUPPORTED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/tiff',
  'image/bmp',
]);

export function isSupportedMimeType(mimeType: string | null | undefined): boolean {
  return mimeType != null && SUPPORTED_MIME_TYPES.has(mimeType.toLowerCase());
}

/** Fix the OCR confusions the extractor is sensitive to; raw text is kept separately. */
export function normalizeOcrText(text: string): string {
  return text.replace(/\bIbs\b/g, 'lbs').replace(/\bIbs\./g, 'lbs.');
}

/**
 * Run a document tool with the buffer on stdin and stdout captured.
 * Implemented on `spawn` with an explicit stdin write: `execFile`'s
 * `input` option does not deliver stdin reliably in this environment
 * (both pdftotext and tesseract hang waiting for input), while spawn
 * with `child.stdin.end(buffer)` works.
 */
function runCommand(
  command: string,
  args: string[],
  input: Buffer,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { timeout: timeoutMs });
    } catch (err) {
      reject(err);
      return;
    }
    const chunks: Buffer[] = [];
    const errorChunks: Buffer[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new ApiError('INTEGRATION_ERROR', 504, `Document tool ${command} timed out`));
      }
    }, timeoutMs);
    timer.unref();
    child.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      if (Buffer.concat(chunks).length > 16 * 1024 * 1024) {
        child.kill('SIGKILL');
      }
    });
    child.stderr.on('data', (chunk: Buffer) => errorChunks.push(chunk));
    child.on('error', (err: Error & { code?: unknown }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(
          new ApiError(
            'INTEGRATION_ERROR',
            503,
            `Document tool ${command} is not installed on this host`,
          ),
        );
        return;
      }
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        // pdftotext exits non-zero on a damaged PDF; tesseract on an
        // unreadable image. Both mean "no text could be read", not a crash.
        reject(new EmptyDocumentError());
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

/**
 * Extract readable text from a document buffer. Returns the raw text and,
 * for OCR, the normalized text the extractor should use. Throws
 * UnsupportedDocumentError / EmptyDocumentError when nothing readable
 * can be produced.
 *
 * Scanned PDFs (valid file, no text layer) fall back to rendering the
 * first 5 pages with `pdftoppm` and OCRing them (`method: 'pdf-ocr'`),
 * because a photo of a BOL is still a BOL. A damaged PDF (pdftotext
 * exits non-zero) does not get the fallback: the renderer fails on the
 * same file, so the honest answer is "no readable text".
 */
export async function extractTextFromBuffer(
  mimeType: string,
  buffer: Buffer,
): Promise<{
  text: string;
  normalizedText: string;
  method: 'pdf' | 'ocr' | 'text' | 'pdf-ocr';
}> {
  if (buffer.length === 0) throw new EmptyDocumentError();
  if (buffer.length > MAX_ATTACHMENT_BYTES) {
    throw new ApiError('VALIDATION_ERROR', 400, 'Attachment exceeds the 10MB limit');
  }
  const mime = mimeType.toLowerCase();
  if (mime === 'text/plain') {
    const text = buffer.toString('utf8');
    if (text.trim().length === 0) throw new EmptyDocumentError();
    return { text, normalizedText: text, method: 'text' };
  }
  if (mime === 'application/pdf') {
    const text = await runCommand('pdftotext', ['-layout', '-', '-'], buffer, 30_000);
    if (text.trim().length > 0) {
      return { text, normalizedText: text, method: 'pdf' };
    }
    const pageCount = await getPdfPageCount(mime, buffer);
    const ocrText = await ocrPdfPages(buffer, pageCount);
    if (ocrText.trim().length === 0) throw new EmptyDocumentError();
    return { text: ocrText, normalizedText: normalizeOcrText(ocrText), method: 'pdf-ocr' };
  }
  if (mime.startsWith('image/')) {
    if (!isSupportedMimeType(mime)) throw new UnsupportedDocumentError(mime);
    const text = await runCommand('tesseract', ['stdin', 'stdout', '--psm', '6'], buffer, 60_000);
    if (text.trim().length === 0) throw new EmptyDocumentError();
    return { text, normalizedText: normalizeOcrText(text), method: 'ocr' };
  }
  throw new UnsupportedDocumentError(mime);
}

/** Run a tool that writes files (no stdin, no captured stdout). */
function runTool(command: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { timeout: timeoutMs });
    } catch (err) {
      reject(err);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new ApiError('INTEGRATION_ERROR', 504, `Document tool ${command} timed out`));
      }
    }, timeoutMs);
    timer.unref();
    child.on('error', (err: Error & { code?: unknown }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err.code === 'ENOENT') {
        reject(
          new ApiError(
            'INTEGRATION_ERROR',
            503,
            `Document tool ${command} is not installed on this host`,
          ),
        );
        return;
      }
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // A renderer failure on a damaged PDF means "no text could be
      // read", same as a failed pdftotext run.
      if (code !== 0) reject(new EmptyDocumentError());
      else resolve();
    });
  });
}

const PDF_OCR_MAX_PAGES = 5;
const PDF_OCR_DPI = 200;

/** Render a PDF's first pages to PNGs and OCR them, in page order. */
async function ocrPdfPages(buffer: Buffer, pageCount: number): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'truckingops-pdf-ocr-'));
  try {
    const inputPath = path.join(dir, 'input.pdf');
    await writeFile(inputPath, buffer);
    const lastPage = pageCount > 0 ? Math.min(pageCount, PDF_OCR_MAX_PAGES) : PDF_OCR_MAX_PAGES;
    await runTool(
      'pdftoppm',
      [
        '-png',
        '-r',
        String(PDF_OCR_DPI),
        '-f',
        '1',
        '-l',
        String(lastPage),
        inputPath,
        path.join(dir, 'page'),
      ],
      60_000,
    );
    const files = (await readdir(dir))
      .filter((f) => f.startsWith('page-') && f.endsWith('.png'))
      .sort();
    const texts: string[] = [];
    for (const file of files) {
      const png = await readFile(path.join(dir, file));
      texts.push(await runCommand('tesseract', ['stdin', 'stdout', '--psm', '6'], png, 60_000));
    }
    return texts.join('\n');
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Page count for a PDF buffer via `pdfinfo` (poppler, stdin). Returns 1
 * for non-PDF buffers and 0 when the count cannot be determined — the
 * caller treats 0 as "unknown", never as a real count.
 */
export async function getPdfPageCount(mimeType: string, buffer: Buffer): Promise<number> {
  if (mimeType.toLowerCase() !== 'application/pdf') return 1;
  try {
    const output = await runCommand('pdfinfo', ['-'], buffer, 10_000);
    const match = /^Pages:\s*(\d+)$/m.exec(output);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}
