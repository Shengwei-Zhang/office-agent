import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { importWorkbook, readOverrides, saveKnowledge } from './infrastructure/qa-knowledge';

/** npm run qa:import -- <工作簿.xlsx> [--no-images]: the finance Q&A workbook into <OA_DATA_DIR>/qa (see docs/qa-agent.md).
 * A running server picks the new knowledge base up by itself. */
const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
if (!file) {
  console.error('用法：npm run qa:import -- <工作簿.xlsx> [--no-images]');
  process.exit(1);
}
const dir = path.join(path.resolve(process.env.OA_DATA_DIR || 'data'), 'qa');
const imported = importWorkbook(fs.readFileSync(file), path.basename(file),
  { images: !args.includes('--no-images'), overrides: readOverrides(dir) });
saveKnowledge(dir, imported);

const { entries } = imported.kb;
const qa = entries.filter(entry => entry.kind === 'qa').length;
console.log(`已导入 ${entries.length} 条：问答 ${qa}、办事指南 ${entries.length - qa}；图片 ${imported.media.size} 张 → ${dir}`);
if (imported.skipped.length) console.log(`按 overrides.json 隐藏：${imported.skipped.join('、')}`);
// What the cleaning may have missed: a person's name stays in the question unless overrides.json corrects it.
const review = entries.filter(entry => /老师|同学|我和|我们组|课题组|学生/.test(entry.question));
if (review.length) {
  console.log(`\n以下 ${review.length} 条的问题可能仍含人名，请核对；需要时在 ${path.join(dir, 'overrides.json')} 中改写或隐藏：`);
  for (const entry of review) console.log(`  ${entry.id}  ${entry.question.replace(/\s+/g, ' ').slice(0, 70)}`);
}
