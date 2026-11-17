#!/usr/bin/env node
// 报销助手 飞书申请客户端（境内差旅单）：替申请人在本机报销助手服务中准备申请、上传票据、提交审核、查询进度。
// 只调用 /api/bot/ 接口；不能写入学校 OA（经费选择、保存、提交由审核人在飞书审核卡片上完成）。
// 需要 Node.js 22+；环境变量 REIM_BOT_TOKEN（必填）、REIM_URL（默认 http://127.0.0.1:4317）、REIM_APPLICANT_ID（可代替 --user）。
import fs from 'node:fs';
import path from 'node:path';

const USAGE = `用法（申请号形如 R261117-1a2b）：
  reim.mjs new --user <飞书ID> --name <申请人姓名>        新建申请
  reim.mjs list --user <飞书ID>                          我的申请和进度
  reim.mjs show <申请号> --user <飞书ID>                  申请详情、缺少的信息、OA 状态
  reim.mjs add <申请号> <文件...> --user <飞书ID>          上传票据（PDF、docx、png、jpg，每个 ≤ 8 MB）
  reim.mjs remove <申请号> <文件名> --user <飞书ID>        删除一个票据
  reim.mjs set <申请号> --user <飞书ID> [选项]             填写信息，列表项重复给出即整体替换：
      --reason <报销事由>  --explain <情况说明>
      --traveller <姓名,学号或工号,教工|学生>   （每位出差人一次）
      --payee <姓名,学号或工号[,金额]>          （每位收款人一次，最多一位不写金额）
      --prepaid <预付借款单号>                   （可选）
  reim.mjs submit <申请号> --user <飞书ID>                提交审核（信息齐全才可以）
  reim.mjs withdraw <申请号> --user <飞书ID>              撤回审核中的申请以便修改
  reim.mjs cancel <申请号> --user <飞书ID>                撤销申请
  加 --json 输出原始 JSON。`;

const MAX_BYTES = 8 * 1024 * 1024;
const EXT = /\.(pdf|docx|png|jpe?g)$/i;

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

function parse(argv) {
  const args = { _: [], traveller: [], payee: [], prepaid: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { args._.push(arg); continue; }
    const key = arg.slice(2);
    if (key === 'json' || key === 'help') { args[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) fail(`${arg} 缺少取值。\n\n${USAGE}`);
    if (Array.isArray(args[key])) args[key].push(value);
    else args[key] = value;
  }
  return args;
}

const KINDS = { 教工: 'staff', 教师: 'staff', 职工: 'staff', staff: 'staff', 学生: 'student', student: 'student' };

function traveller(text) {
  const [name, code, kind] = text.split(/[,，]/).map(part => part.trim());
  if (!name || !code || !KINDS[kind]) fail(`--traveller “${text}” 格式应为：姓名,学号或工号,教工|学生`);
  return { name, code, kind: KINDS[kind] };
}

function payee(text) {
  const [name, code, amount] = text.split(/[,，]/).map(part => part.trim());
  if (!name || !code) fail(`--payee “${text}” 格式应为：姓名,学号或工号[,金额]`);
  return { name, code, ...(amount ? { amount: amount.replace(/元$/, '') } : {}) };
}

async function call(method, route, body) {
  const token = process.env.REIM_BOT_TOKEN;
  if (!token) fail('未设置 REIM_BOT_TOKEN（与报销助手服务 .env 中的相同）。', 2);
  const base = (process.env.REIM_URL || 'http://127.0.0.1:4317').replace(/\/$/, '');
  let response;
  try {
    response = await fetch(`${base}${route}`, {
      method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(240_000),
    });
  } catch (error) {
    fail(`连不上报销助手服务（${base}）：${error.message}。请确认服务已启动。`, 3);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) fail(`失败：${data.error || data.message || `HTTP ${response.status}`}`, 4);
  return data;
}

function printView(data, args) {
  if (args.json) return console.log(JSON.stringify(data, null, 2));
  if (data.file) console.log(`已读取：${data.file}\n`);
  console.log(data.summary);
  if (data.files?.length) console.log(`\n票据识别：\n${data.files.map(line => `  - ${line}`).join('\n')}`);
  if (data.suggestedReason && !data.request.reason) console.log(`\n票据中识别出的事由（请申请人确认后再填写）：${data.suggestedReason}`);
  if (data.problems?.length) console.log(`\n还缺少：\n${data.problems.map(line => `  - ${line}`).join('\n')}`);
  else if (data.ready) console.log(`\n信息已齐全：请申请人确认以上内容后，执行 submit ${data.request.id} 提交审核。`);
}

async function main() {
  const args = parse(process.argv.slice(2));
  const [command, id, ...rest] = args._;
  if (args.help || !command) return console.log(USAGE);
  const user = args.user || process.env.REIM_APPLICANT_ID;
  if (!user) fail('缺少申请人：请用 --user 给出申请人的飞书 ID（或设置 REIM_APPLICANT_ID）。');
  const needId = () => { if (!/^R\d{6}-[0-9a-f]{4}$/.test(id || '')) fail(`缺少或无效的申请号。\n\n${USAGE}`); return id; };
  const q = `user=${encodeURIComponent(user)}`;
  switch (command) {
    case 'new': {
      if (!args.name) fail('新建申请需要 --name <申请人姓名>。');
      const data = await call('POST', '/api/bot/requests', { user, name: args.name });
      if (args.json) return console.log(JSON.stringify(data, null, 2));
      console.log(`已新建申请 ${data.request.id}。`);
      return printView(data, args);
    }
    case 'list': {
      const { requests } = await call('GET', `/api/bot/requests?${q}`);
      if (args.json) return console.log(JSON.stringify(requests, null, 2));
      if (!requests.length) return console.log('没有申请。');
      for (const item of requests) {
        console.log(`${item.id}  ${item.statusText}${item.documentNumber ? `  OA 单号 ${item.documentNumber}` : ''}${item.oaStatus ? `（OA：${item.oaStatus}）` : ''}`
          + `  ${item.reason || '（未填事由）'}${item.returnReason ? `  退回原因：${item.returnReason}` : ''}`);
      }
      return;
    }
    case 'show': return printView(await call('GET', `/api/bot/requests/${needId()}?${q}`), args);
    case 'add': {
      needId();
      if (!rest.length) fail('请给出要上传的文件路径。');
      let last;
      for (const file of rest) {
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat?.isFile()) fail(`找不到文件：${file}`);
        if (!EXT.test(file)) fail(`不支持的文件类型：${file}（只收 PDF、docx、png、jpg）`);
        if (stat.size > MAX_BYTES) fail(`文件超过 8 MB：${file}`);
        last = await call('POST', `/api/bot/requests/${id}/files`, { user, name: path.basename(file), base64: fs.readFileSync(file).toString('base64') });
        if (!args.json) console.log(`已上传：${last.file}`);
      }
      if (!args.json) console.log('');
      return printView({ ...last, file: undefined }, args);
    }
    case 'remove': {
      needId();
      if (!rest[0]) fail('请给出要删除的票据文件名。');
      return printView(await call('POST', `/api/bot/requests/${id}/files/remove`, { user, name: rest[0] }), args);
    }
    case 'set': {
      needId();
      const body = { user };
      if (args.reason !== undefined) body.reason = args.reason;
      if (args.explain !== undefined) body.explain = args.explain;
      if (args.traveller.length) body.travellers = args.traveller.map(traveller);
      if (args.payee.length) body.payees = args.payee.map(payee);
      if (args.prepaid.length) body.prepaidOrders = args.prepaid.filter(item => item !== 'none');
      if (Object.keys(body).length === 1) fail('没有要填写的内容。');
      return printView(await call('POST', `/api/bot/requests/${id}`, body), args);
    }
    case 'submit': case 'withdraw': case 'cancel': {
      const data = await call('POST', `/api/bot/requests/${needId()}/${command}`, { user });
      if (!args.json) console.log({ submit: '已提交审核，审核人会在飞书中处理；可随时用 show 或 list 查询进度。', withdraw: '已撤回，可以修改后重新提交审核。', cancel: '已撤销。' }[command] + '\n');
      return printView(data, args);
    }
    default:
      fail(`未知命令：${command}\n\n${USAGE}`);
  }
}

main().catch(error => fail(`出错：${error.message}`));
