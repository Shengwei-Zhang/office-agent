import fs from 'node:fs';
import path from 'node:path';
import { entriesFromFaq, entriesFromGuideSheet, entriesFromQaSheet, QaIndex, SYSTEM_TOPIC, type KnowledgeBase, type QaEntry } from '../domain/qa';

/** A knowledge file of the repository in the FAQ format (docs/faq.md, docs/finance-notices.md) and the category of its entries. */
export interface KnowledgeDoc { file: string; topic: string }
import { readXlsx, type Sheet } from './xlsx';

/** The knowledge base on disk: <OA_DATA_DIR>/qa/kb.json, the pictures in qa/media/, corrections in qa/overrides.json;
 * and 报销助手常见问题 from the repository (docs/faq.md), which changes with the code. */

const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };

/** Corrections by entry id, kept across imports: a cleaner question or answer, or hidden. */
export type Overrides = Record<string, { question?: string; answer?: string; hidden?: boolean }>;

export interface Imported { kb: KnowledgeBase; media: Map<string, Buffer>; skipped: string[] }

/** The 问&答 and 办事指南 sheets of the finance Q&A workbook, with the pictures in their rows. */
export function importWorkbook(buffer: Buffer, source: string, options: { images?: boolean; overrides?: Overrides } = {}): Imported {
  const sheets = readXlsx(buffer);
  const qa = sheets.find(sheet => sheet.rows.some(row => row.some(value => value.trim() === '序号')) && /问|答|q&?a/i.test(sheet.name))
    ?? sheets.find(sheet => sheet.rows.some(row => row.some(value => value.trim() === '序号')));
  if (!qa) throw new Error('工作簿中找不到“问&答”工作表（含“序号”表头）。');
  const guide = sheets.find(sheet => sheet !== qa && /工作表1|指南|流程/.test(sheet.name));
  const media = new Map<string, Buffer>();
  const withImages = (sheet: Sheet, prefix: string, entries: Array<QaEntry & { row: number }>) => entries.map(({ row, ...entry }) => {
    if (options.images === false) return entry;
    sheet.pictures.filter(picture => picture.row === row).forEach((picture, index) => {
      const extension = path.extname(picture.name).toLowerCase();
      if (!IMAGE_TYPES[extension]) return;
      const name = `${prefix}-${entry.id}-${index + 1}${extension}`;
      media.set(name, picture.data);
      entry.images.push(name);
    });
    return entry;
  });
  const all = [...withImages(qa, 'qa', entriesFromQaSheet(qa.rows)), ...(guide ? withImages(guide, 'guide', entriesFromGuideSheet(guide.rows)) : [])];
  const skipped: string[] = [];
  const entries = all.flatMap(entry => {
    const fix = options.overrides?.[entry.id];
    if (fix?.hidden) {
      skipped.push(entry.id);
      entry.images.forEach(name => media.delete(name));
      return [];
    }
    return [{ ...entry, question: fix?.question?.trim() || entry.question, answer: fix?.answer?.trim() || entry.answer }];
  });
  return { kb: { schemaVersion: 1, source, importedAt: new Date().toISOString(), entries }, media, skipped };
}

export function readOverrides(dir: string): Overrides {
  const file = path.join(dir, 'overrides.json');
  if (!fs.existsSync(file)) return {};
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('overrides.json 应为 { "条目编号": { … } } 形式的对象。');
  return data as Overrides;
}

/** Writes kb.json and replaces qa/media with `media`; the old base stays until the new one is complete. */
export function saveKnowledge(dir: string, { kb, media }: Pick<Imported, 'kb' | 'media'>) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next = path.join(dir, `media.${process.pid}.tmp`), current = path.join(dir, 'media'), old = path.join(dir, `media.${process.pid}.old`);
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next, { mode: 0o700 });
  for (const [name, data] of media) fs.writeFileSync(path.join(next, name), data, { mode: 0o600 });
  if (fs.existsSync(current)) fs.renameSync(current, old);
  fs.renameSync(next, current);
  fs.rmSync(old, { recursive: true, force: true });
  const temp = path.join(dir, `kb.${process.pid}.tmp`);
  fs.writeFileSync(temp, JSON.stringify(kb, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, path.join(dir, 'kb.json'));
}

const modified = (file: string) => { try { return fs.statSync(file).mtimeMs; } catch { return undefined; } };

/** kb.json and the FAQ as the server reads them: loaded again when either file changes (after `npm run qa:import`, or
 * an edit of docs/faq.md), no restart. Either alone is a knowledge base. */
export class KnowledgeStore {
  private loaded?: { key: string; kb: KnowledgeBase; index: QaIndex };

  private readonly docs: KnowledgeDoc[];

  /** `docs`: a file name is the 报销助手 FAQ; a list gives each file its category. */
  constructor(readonly dir: string, docs?: string | KnowledgeDoc[]) {
    this.docs = typeof docs === 'string' ? [{ file: docs, topic: SYSTEM_TOPIC }] : docs ?? [];
  }

  current(): { kb: KnowledgeBase; index: QaIndex } | undefined {
    const file = path.join(this.dir, 'kb.json');
    const kbTime = modified(file), docTimes = this.docs.map(doc => modified(doc.file));
    if (kbTime === undefined && docTimes.every(time => time === undefined)) { this.loaded = undefined; return undefined; }
    const key = `${kbTime}:${docTimes.join(':')}`;
    if (this.loaded?.key !== key) {
      let kb: KnowledgeBase = { schemaVersion: 1, source: '', importedAt: '', entries: [] };
      if (kbTime !== undefined) {
        kb = JSON.parse(fs.readFileSync(file, 'utf8')) as KnowledgeBase;
        if (kb.schemaVersion !== 1 || !Array.isArray(kb.entries)) throw new Error('知识库文件格式不支持，请重新导入。');
      }
      const loaded = this.docs.filter((_, index) => docTimes[index] !== undefined)
        .map(doc => ({ name: path.basename(doc.file), entries: entriesFromFaq(fs.readFileSync(doc.file, 'utf8'), doc.topic) }));
      const merged = { ...kb, source: [kb.source, ...loaded.filter(doc => doc.entries.length).map(doc => doc.name)].filter(Boolean).join(' + '),
        entries: [...kb.entries, ...loaded.flatMap(doc => doc.entries)] };
      this.loaded = { key, kb: merged, index: new QaIndex(merged.entries) };
    }
    return this.loaded;
  }

  /** A picture of the knowledge base: only a name some entry lists, never a path. */
  media(name: string): { type: string; data: Buffer } | undefined {
    const known = this.current()?.kb.entries.some(entry => entry.images.includes(name));
    const type = IMAGE_TYPES[path.extname(name).toLowerCase()];
    if (!known || !type || name !== path.basename(name)) return undefined;
    try { return { type, data: fs.readFileSync(path.join(this.dir, 'media', name)) }; } catch { return undefined; }
  }
}
