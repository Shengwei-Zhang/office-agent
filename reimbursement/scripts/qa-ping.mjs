// Checks the knowledge Q&A model gateway from .env: each model answers, streams, and (where supported) calls a tool.
// Usage: npm run qa:ping [-- model ...]. Needs the campus network for the school gateway.
import 'dotenv/config';

const url = process.env.QA_LLM_CHAT_URL, key = process.env.QA_LLM_API_KEY;
if (!url || !key) { console.error('请在 .env 设置 QA_LLM_CHAT_URL 和 QA_LLM_API_KEY。'); process.exit(1); }
const models = process.argv.slice(2).length ? process.argv.slice(2)
  : [...new Set([process.env.QA_LLM_MODEL, process.env.QA_LLM_FALLBACK_MODEL, 'qwen-instruct', 'deepseek-pro', 'glm-chat', 'kimi'].filter(Boolean))];

const call = body => fetch(url, { method: 'POST', signal: AbortSignal.timeout(60_000),
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
const describe = error => error?.cause?.code === 'ENOTFOUND' ? `无法解析 ${new URL(url).host}（需要校园网或 VPN）` : String(error?.cause?.message || error?.message || error);

const tool = { type: 'function', function: { name: 'search_policy', description: '检索学校财务制度',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } } };

for (const model of models) {
  const row = [model];
  try {
    const started = Date.now();
    const plain = await call({ model, messages: [{ role: 'user', content: '只回复 OK' }], max_completion_tokens: 16 });
    const data = await plain.json().catch(() => ({}));
    row.push(plain.ok ? `对话 ✓ ${Date.now() - started} ms「${String(data.choices?.[0]?.message?.content ?? '').trim().slice(0, 20)}」`
      : `对话 ✗ HTTP ${plain.status} ${JSON.stringify(data).slice(0, 160)}`);
    if (plain.ok) {
      const streamed = await call({ model, stream: true, messages: [{ role: 'user', content: '数到3' }], max_completion_tokens: 32 });
      const text = streamed.ok ? await streamed.text() : '';
      row.push(streamed.ok && text.includes('data:') ? `流式 ✓ ${text.split('\ndata:').length - 1} 段` : `流式 ✗ HTTP ${streamed.status}`);
      const tooled = await call({ model, tools: [tool], messages: [{ role: 'user', content: '查一下差旅住宿标准' }], max_completion_tokens: 128 });
      const message = (await tooled.json().catch(() => ({}))).choices?.[0]?.message;
      row.push(tooled.ok && message?.tool_calls?.length ? '工具调用 ✓' : `工具调用 ✗${tooled.ok ? '（未调用）' : ` HTTP ${tooled.status}`}`);
    }
  } catch (error) { row.push(`✗ ${describe(error)}`); }
  console.log(row.join('  |  '));
}
