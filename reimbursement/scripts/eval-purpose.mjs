// Offline check of the 出差事由 a 境内差旅单 gets, on one's own past 报销材料 (run `npm run build` first):
//   node scripts/eval-purpose.mjs <材料目录> [--model] [--limit N]
// Every folder holding tickets or 携程 documents is one trip: its files are read as the page reads them, the rules'
// candidates and (with --model) the school model's answer are written to data/eval/purpose-<time>.tsv beside the folder's
// own name, which says what the trip was for. Files, texts and results stay on this machine (data/ is not in Git).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env') });
const args = process.argv.slice(2);
const dir = args.find(arg => !arg.startsWith('--') && !/^\d+$/.test(arg));
const useModel = args.includes('--model');
const limit = Number(args[args.indexOf('--limit') + 1]) || Infinity;
if (!dir) { console.error('用法：node scripts/eval-purpose.mjs <材料目录> [--model] [--limit N]'); process.exit(1); }

const require = (await import('node:module')).createRequire(import.meta.url);
const { parseItineraryFile } = require(path.join(root, 'dist/infrastructure/itinerary-files.js'));
const { chatFromEnv } = require(path.join(root, 'dist/infrastructure/llm-client.js'));
const { PurposeService } = require(path.join(root, 'dist/application/purpose-service.js'));
const { purposeCandidates, purposeTexts } = await import(path.join(root, 'public/js/purpose.js'));
const service = useModel ? new PurposeService(chatFromEnv()) : undefined;
if (useModel && !service.configured) { console.error('.env 中没有 QA_LLM_*，无法调用学校大模型。'); process.exit(1); }

const READABLE = /\.(pdf|docx|png|jpe?g)$/i;
const TRAVEL = new Set(['train', 'flight', 'flight_other', 'hotel']);
/** Folders holding readable files directly, each one trip. */
function folders(start) {
  const found = [];
  const walk = at => {
    const entries = fs.readdirSync(at, { withFileTypes: true }).filter(entry => !entry.name.startsWith('.') && !entry.name.startsWith('~$'));
    const files = entries.filter(entry => entry.isFile() && READABLE.test(entry.name)).map(entry => path.join(at, entry.name));
    if (files.length) found.push({ at, files });
    for (const entry of entries) if (entry.isDirectory()) walk(path.join(at, entry.name));
  };
  walk(start);
  return found;
}

/** The folder's name as words: Latin runs of 3+ letters, and Chinese pairs; a person's name or a place also counts, so
 * this only says whether the 事由 and the name share anything. */
const words = text => {
  const flat = String(text).normalize('NFKC').toLowerCase();
  return new Set([...flat.matchAll(/[a-z]{3,}/g)].map(match => match[0])
    .concat([...flat.matchAll(/[一-龥]+/g)].flatMap(match => [...match[0]].slice(1).map((char, index) => match[0][index] + char)))
    .filter(word => !['差旅', '报销', '材料', '发票', '打印', '机票', '往返', '酒店', '出差'].includes(word)));
};
const overlap = (a, b) => { const left = words(a), right = words(b); return [...left].filter(word => right.has(word)).length; };

const trips = folders(path.resolve(dir));
const outDir = path.join(root, 'data', 'eval');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `purpose-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.tsv`);
// Written row by row, so a long run keeps what it did.
fs.writeFileSync(out, `${['目录', '文件数', '本机规则', '规则来源', '学校大模型', '规则与目录名相符', '模型与目录名相符'].join('\t')}\n`);
const tally = { trips: 0, ruleFound: 0, modelFound: 0, ruleMatch: 0, modelMatch: 0, failed: 0 };
for (const trip of trips) {
  if (tally.trips >= limit) break;
  const items = [];
  for (const file of trip.files.slice(0, 25)) {
    try {
      const buffer = fs.readFileSync(file);
      if (buffer.length <= 8 * 1024 * 1024) items.push(...await parseItineraryFile(path.basename(file), buffer));
    } catch { /* unreadable: skipped, as the page would show it */ }
  }
  if (!items.some(item => TRAVEL.has(item.type))) continue;
  tally.trips++;
  const names = [...new Set(items.flatMap(item => [item.passenger, item.guest].filter(Boolean)))];
  const sources = { documents: items.filter(item => item.type === 'document'), ctripItems: items.filter(item => item.tripReason),
    meetings: items.filter(item => item.type === 'meeting_invoice'), names };
  const [best] = purposeCandidates(sources);
  let model = '';
  const texts = purposeTexts(sources);
  if (service && texts.length) {
    try { model = (await service.ask(texts, names)).purpose; } catch (error) { model = `（失败：${error.message}）`; tally.failed++; }
  }
  const label = path.relative(path.resolve(dir), trip.at);
  const ruleHit = best ? overlap(best.text, label) > 0 : false, modelHit = model && !model.startsWith('（') ? overlap(model, label) > 0 : false;
  if (best) tally.ruleFound++;
  if (model && !model.startsWith('（')) tally.modelFound++;
  if (ruleHit) tally.ruleMatch++;
  if (modelHit) tally.modelMatch++;
  fs.appendFileSync(out, `${[label, trip.files.length, best?.text ?? '', best?.from ?? '', model, ruleHit ? '是' : '', modelHit ? '是' : ''].join('\t')}\n`);
  process.stdout.write(`\r已处理 ${tally.trips} 次出差`);
}
const share = count => (tally.trips ? `${count}（${Math.round((count / tally.trips) * 100)}%）` : '0');
console.log(`\n共 ${tally.trips} 次出差。本机规则给出事由 ${share(tally.ruleFound)}，与目录名相符 ${share(tally.ruleMatch)}`
  + (useModel ? `；学校大模型给出 ${share(tally.modelFound)}，相符 ${share(tally.modelMatch)}，失败 ${tally.failed}` : '') + `。\n明细：${path.relative(root, out)}`);
