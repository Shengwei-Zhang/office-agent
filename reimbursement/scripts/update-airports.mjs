// Refreshes the 境外 airport list in src/domain/airports.ts from OurAirports (public domain): every airport with an IATA
// code and scheduled flights outside the mainland (港澳台 included), with its city. The mainland list is kept by hand
// (Chinese city names); mainland airports of the data missing from it are printed, to add.
// Usage: node scripts/update-airports.mjs [airports.csv]   (downloads the file when none is given)
import fs from 'node:fs';

const FILE = new URL('../src/domain/airports.ts', import.meta.url);
const URL_CSV = 'https://davidmegginson.github.io/ourairports-data/airports.csv';

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map(values => Object.fromEntries(head.map((key, index) => [key, values[index] ?? ''])));
}

const csv = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : await (await fetch(URL_CSV)).text();
const airports = parseCsv(csv).filter(row => /^[A-Z]{3}$/.test(row.iata_code) && row.scheduled_service === 'yes'
  && ['large_airport', 'medium_airport', 'small_airport'].includes(row.type));
const source = fs.readFileSync(FILE, 'utf8');
const mainland = new Set([...source.slice(source.indexOf('MAINLAND_AIRPORTS'), source.indexOf('const ABROAD_NAMES')).matchAll(/\b([A-Z]{3}):/g)].map(match => match[1]));
const missing = airports.filter(row => row.iso_country === 'CN' && !mainland.has(row.iata_code));
const abroad = airports.filter(row => row.iso_country !== 'CN' && !mainland.has(row.iata_code))
  .sort((a, b) => a.iata_code.localeCompare(b.iata_code))
  .map(row => `${row.iata_code}:${(row.municipality || row.name).replace(/[|:\n]/g, ' ').replace(/\s+/g, ' ').trim()}`);
const block = `// ABROAD BEGIN (scripts/update-airports.mjs, ${new Date().toISOString().slice(0, 10)}, ${abroad.length} airports)\n`
  + `const ABROAD_DATA = ${JSON.stringify(abroad.join('|'))};\n// ABROAD END`;
fs.writeFileSync(FILE, source.replace(/\/\/ ABROAD BEGIN[\s\S]*?\/\/ ABROAD END/, block));
console.log(`境外 ${abroad.length} 个机场已写入 src/domain/airports.ts。`);
if (missing.length) console.log(`大陆机场未在 MAINLAND_AIRPORTS 中（请补中文城市名）：\n${missing.map(row => `  ${row.iata_code}  ${row.municipality}  ${row.name}`).join('\n')}`);
