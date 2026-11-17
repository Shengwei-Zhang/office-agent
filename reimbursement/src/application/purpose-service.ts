import { createHash } from 'node:crypto';
import { AppError } from '../domain/job';
import { PURPOSE_PROMPT, purposeFromReply, redactForModel } from '../domain/purpose';
import type { ChatModel } from '../infrastructure/llm-client';

/** 出差事由 by the school's model, asked by the page once its 票据 are read. The texts (notice openings, 携程 出差原因, loan
 * 摘要, the page's own candidates) are redacted again here; the travellers' names only clean the answer, they are not sent.
 * The same texts are asked once: answers are kept in memory (the last 500). */
export class PurposeService {
  private readonly answers = new Map<string, { purpose: string; model: string }>();

  constructor(private readonly chat: ChatModel | undefined) {}

  get configured() { return Boolean(this.chat); }

  async ask(texts: unknown, names: unknown = []): Promise<{ purpose: string; model: string }> {
    if (!this.chat) throw new AppError(503, '服务器未配置学校大模型接口（QA_LLM_*），无法识别事由。');
    if (!Array.isArray(texts) || !texts.length || texts.length > 12 || texts.some(text => typeof text !== 'string' || text.length > 2000)) {
      throw new AppError(400, '事由识别的内容无效。');
    }
    const people = Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string' && name.length <= 30).slice(0, 20) : [];
    const content = (texts as string[]).map(text => redactForModel(text, 1200)).filter(Boolean).join('\n---\n').slice(0, 5000);
    if (!content) throw new AppError(400, '没有可用于识别事由的文字。');
    const key = createHash('sha256').update(JSON.stringify([content, people])).digest('hex');
    const known = this.answers.get(key);
    if (known) return known;
    const reply = await this.chat.stream([{ role: 'system', content: PURPOSE_PROMPT }, { role: 'user', content }], () => undefined);
    const answer = { purpose: purposeFromReply(reply.text, people) ?? '', model: reply.model };
    this.answers.set(key, answer);
    if (this.answers.size > 500) this.answers.delete(this.answers.keys().next().value!);
    return answer;
  }
}
