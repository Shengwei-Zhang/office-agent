import { inflateRawSync } from 'node:zlib';
import path from 'node:path';

/** A minimal .xlsx reader for the knowledge-base import: cell text of each sheet and the pictures anchored to cells.
 * No formulas, styles or dates — the workbook is read for its text. Only stored and deflated zip entries. */

export interface SheetPicture { row: number; col: number; name: string; data: Buffer }
export interface Sheet {
  name: string;
  /** rows[row][col], both 0-based as in the sheet; empty cells are ''. Missing rows are []. */
  rows: string[][];
  pictures: SheetPicture[];
}

const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** The zip's files by name, from the central directory. */
function unzip(buffer: Buffer): Map<string, Buffer> {
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65_535); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('不是有效的 xlsx 文件（找不到 zip 目录）。');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('xlsx 的 zip 目录已损坏。');
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20), size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28), extra = buffer.readUInt16LE(offset + 30), comment = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extra + comment;
    if (name.endsWith('/') || size > MAX_ENTRY_BYTES) continue;
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    if (method === 0) files.set(name, Buffer.from(raw));
    else if (method === 8) files.set(name, inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES }));
  }
  return files;
}

const decode = (text: string) => text.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, entity: string) => {
  const named: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  if (named[entity.toLowerCase()]) return named[entity.toLowerCase()];
  return String.fromCodePoint(entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10));
});
/** The text of every <t> inside `xml` (a shared string or an inline string, with its rich-text runs). */
const texts = (xml: string) => [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(m => decode(m[1])).join('');
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];

function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.match(/^[A-Z]+/)?.[0] ?? '') n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

/** Relationship id → target path, resolved against the part that owns the .rels file. */
function relations(files: Map<string, Buffer>, part: string): Map<string, string> {
  const rels = files.get(path.posix.join(path.posix.dirname(part), '_rels', `${path.posix.basename(part)}.rels`));
  const map = new Map<string, string>();
  for (const [tag] of (rels?.toString('utf8') ?? '').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(tag, 'Id'), target = attr(tag, 'Target');
    if (!id || !target || attr(tag, 'TargetMode') === 'External') continue;
    map.set(id, target.startsWith('/') ? target.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(part), target)));
  }
  return map;
}

export function readXlsx(buffer: Buffer): Sheet[] {
  const files = unzip(buffer);
  const xml = (name: string) => files.get(name)?.toString('utf8') ?? '';
  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => texts(m[1]));
  const workbookRels = relations(files, 'xl/workbook.xml');
  const sheets: Sheet[] = [];
  for (const [tag] of xml('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    const part = workbookRels.get(attr(tag, 'r:id') ?? '');
    if (!part) continue;
    const body = xml(part);
    const rows: string[][] = [];
    for (const row of body.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const r = Number(attr(row[1], 'r')) - 1;
      const cells: string[] = [];
      for (const cell of row[2].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(cell[1], 'r'), type = attr(cell[1], 't'), inner = cell[2] ?? '';
        const value = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const text = type === 's' ? shared[Number(value)] ?? '' : type === 'inlineStr' ? texts(inner) : decode(value ?? '');
        if (ref && text) cells[columnIndex(ref)] = text;
      }
      rows[r] = Array.from(cells, item => item ?? '');
    }
    const pictures: SheetPicture[] = [];
    const sheetRels = relations(files, part);
    for (const [drawingTag] of body.matchAll(/<drawing\b[^>]*>/g)) {
      const drawing = sheetRels.get(attr(drawingTag, 'r:id') ?? '');
      if (!drawing) continue;
      const media = relations(files, drawing);
      for (const anchor of xml(drawing).matchAll(/<xdr:(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/xdr:(?:twoCellAnchor|oneCellAnchor)>/g)) {
        const from = anchor[0].match(/<xdr:from>\s*<xdr:col>(\d+)<\/xdr:col>[\s\S]*?<xdr:row>(\d+)<\/xdr:row>/);
        const target = media.get(anchor[0].match(/r:embed="([^"]+)"/)?.[1] ?? '');
        const data = target ? files.get(target) : undefined;
        if (from && target && data) pictures.push({ row: Number(from[2]), col: Number(from[1]), name: path.posix.basename(target), data });
      }
    }
    sheets.push({ name: decode(attr(tag, 'name') ?? ''), rows: Array.from(rows, row => row ?? []), pictures });
  }
  return sheets;
}
