import { existsSync, readFileSync } from 'fs';
import path from 'path';
import { getEnvValue } from '../automation/config';

/** Pages of a PDF as PNG images, for OCR of a PDF whose text is drawn as shapes (a web page printed to PDF, e.g. a
 * 携程 订单详情页): no text layer and no embedded picture to read. Rendered by pdf.js (the build bundled with pdf-parse)
 * in a headless Chrome with no network; the PDF never leaves this machine. */
export async function renderPdfPages(buffer: Buffer, limit = 4, scale = 2): Promise<Buffer[]> {
  // One Chrome at a time for this, like the print PDFs (print-pdf.ts): OCR of a scan is rarely concurrent.
  while (busy) await new Promise<void>(resolve => waiting.push(resolve));
  busy = true;
  try { return await render(buffer, limit, scale); }
  finally {
    busy = false;
    waiting.shift()?.();
  }
}

let busy = false;
const waiting: Array<() => void> = [];

const PDFJS_DIR = path.join(path.dirname(require.resolve('pdf-parse/package.json')), 'lib', 'pdf.js', 'v2.0.550', 'build');

async function render(buffer: Buffer, limit: number, scale: number): Promise<Buffer[]> {
  const { chromium } = await import('playwright');
  const systemChrome = getEnvValue('PLAYWRIGHT_EXECUTABLE_PATH') || getEnvValue('CHROME_EXECUTABLE_PATH')
    || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const browser = await chromium.launch({ headless: true, ...(existsSync(systemChrome) ? { executablePath: systemChrome } : {}) });
  try {
    const context = await browser.newContext({ offline: true });
    // Nothing is fetched: pdf.js and the PDF are handed to the page; blob: URLs (the worker) are local.
    await context.route('**/*', route => (route.request().url().startsWith('blob:') ? route.continue() : route.abort()));
    const page = await context.newPage();
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: readFileSync(path.join(PDFJS_DIR, 'pdf.js'), 'utf8') });
    const pages = await page.evaluate(async ({ worker, data, limit, scale }) => {
      const lib = (window as unknown as { pdfjsLib: any }).pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([worker], { type: 'text/javascript' }));
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      const doc = await lib.getDocument({ data: bytes }).promise;
      const out: string[] = [];
      for (let number = 1; number <= Math.min(doc.numPages, limit); number++) {
        const pdfPage = await doc.getPage(number);
        const viewport = pdfPage.getViewport(scale);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext('2d')!;
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        await pdfPage.render({ canvasContext: context, viewport }).promise;
        out.push(canvas.toDataURL('image/png').split(',')[1]);
      }
      return out;
    }, { worker: readFileSync(path.join(PDFJS_DIR, 'pdf.worker.js'), 'utf8'), data: buffer.toString('base64'), limit, scale });
    return pages.map(base64 => Buffer.from(base64, 'base64'));
  } finally {
    await browser.close();
  }
}
