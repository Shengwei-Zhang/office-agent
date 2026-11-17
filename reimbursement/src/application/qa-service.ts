import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError, object } from '../domain/job';
import { buildMessages, citedSources, maskNumbers, MIN_SCORE, NO_ANSWER, type ChatMessage, type QaEntry } from '../domain/qa';
import type { ChatModel } from '../infrastructure/llm-client';
import type { KnowledgeStore } from '../infrastructure/qa-knowledge';
import type { QaAnswerRecord } from '../infrastructure/usage-stats';

/** Where the counts for /admin go (UsageStats). */
export interface QaUsage {
  qaAsked(visitor: string): void;
  qaAnswered(answer: QaAnswerRecord): void;
  qaFailed(): void;
  qaLimited(): void;
  qaRated(helpful: boolean): void;
}

/** What the page receives while a question is answered (server-sent events, see qa-api.ts). */
export type QaEvent =
  | { type: 'sources'; sources: Array<QaEntry & { n: number }> }
  | { type: 'delta'; text: string }
  | { type: 'done'; answerId: string; cited: number[]; grounded: boolean; model: string; truncated: boolean };

/** Per browser session, and `allPerMinute` for everyone together (a new session is free to open). */
export interface QaLimits { perMinute: number; perDay: number; allPerMinute?: number }

/** A checked question, ready to be answered. */
export interface Question { key: string; question: string; history: ChatMessage[] }

const MAX_QUESTION = 500, MAX_HISTORY = 6, MAX_HISTORY_TEXT = 2000, MAX_SOURCES = 6;
const KEEP_ANSWERS = 500;

/** 财务知识问答: retrieves from the knowledge base, has the model answer from it, records what found no answer and the
 * askers' feedback (questions with numbers masked, no session or account). */
export class QaService {
  private readonly asked = new Map<string, number[]>();
  private everyone: number[] = [];
  /** Counts for the administrator's statistics; none when not set. */
  usage?: QaUsage;
  /** Recent answers, for feedback on them: answerId → what was asked and shown. */
  private readonly answers = new Map<string, { key: string; question: string; ids: string[]; model: string; rated?: boolean }>();

  constructor(readonly store: KnowledgeStore, private readonly chat: ChatModel | undefined,
    private readonly limits: QaLimits = { perMinute: 6, perDay: 50 }, private readonly now = () => Date.now()) {}

  status() {
    const current = this.store.current();
    return { ready: Boolean(current), modelConfigured: Boolean(this.chat), model: this.chat?.model ?? '',
      entries: current?.kb.entries.length ?? 0, importedAt: current?.kb.importedAt ?? '', source: current?.kb.source ?? '' };
  }

  /** Every entry, for browsing and the 办事指南 tab. */
  catalog() {
    const current = this.store.current();
    if (!current) throw new AppError(503, '知识库尚未导入，请管理员运行 npm run qa:import。');
    return { entries: current.kb.entries, importedAt: current.kb.importedAt };
  }

  /** The request checked and counted against the asker's limits; throws before anything is streamed. */
  prepare(key: string, body: unknown): Question {
    const data = object(body);
    const question = typeof data.question === 'string' ? data.question.trim() : '';
    if (!question) throw new AppError(400, '请输入问题。');
    if (question.length > MAX_QUESTION) throw new AppError(400, `问题请控制在 ${MAX_QUESTION} 字以内。`);
    const history: ChatMessage[] = [];
    if (data.history !== undefined) {
      if (!Array.isArray(data.history)) throw new AppError(400, '对话记录格式不正确。');
      for (const item of data.history.slice(-MAX_HISTORY)) {
        const message = object(item);
        if ((message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string') {
          throw new AppError(400, '对话记录格式不正确。');
        }
        history.push({ role: message.role, content: message.content.slice(0, MAX_HISTORY_TEXT) });
      }
    }
    if (!this.store.current()) throw new AppError(503, '知识库尚未导入，请管理员运行 npm run qa:import。');
    const now = this.now(), times = (this.asked.get(key) ?? []).filter(at => now - at < 86_400_000);
    const refuse = (message: string) => { this.usage?.qaLimited(); return new AppError(429, message); };
    if (times.length >= this.limits.perDay) throw refuse(`今天的提问已达 ${this.limits.perDay} 次上限，请明天再来。`);
    if (times.filter(at => now - at < 60_000).length >= this.limits.perMinute) throw refuse('提问太频繁，请稍等一分钟再试。');
    this.everyone = this.everyone.filter(at => now - at < 60_000);
    if (this.everyone.length >= (this.limits.allPerMinute ?? 60)) throw refuse('现在提问的人较多，请稍等一分钟再试。');
    this.everyone.push(now);
    times.push(now);
    this.asked.set(key, times);
    this.usage?.qaAsked(key);
    // Sessions come and go: forget the counts of those that asked nothing for a day.
    if (this.asked.size > 1000) for (const [other, at] of this.asked) if (now - at[at.length - 1] >= 86_400_000) this.asked.delete(other);
    return { key, question, history };
  }

  async answer({ key, question, history }: Question, emit: (event: QaEvent) => void, signal?: AbortSignal): Promise<void> {
    const current = this.store.current();
    if (!current) throw new AppError(503, '知识库尚未导入。');
    // A follow-up (“那学生呢？”) is searched together with the question before it.
    const previous = [...history].reverse().find(message => message.role === 'user')?.content ?? '';
    const hits = current.index.search(previous ? `${question}\n${previous}` : question, MAX_SOURCES);
    const relevant = hits[0]?.score >= MIN_SCORE ? hits.filter(hit => hit.score >= hits[0].score * 0.25) : [];
    const entries = relevant.map(hit => hit.entry);
    emit({ type: 'sources', sources: entries.map((entry, index) => ({ ...entry, n: index + 1 })) });
    const answerId = randomUUID();
    const started = this.now();
    const finish = (text: string, model: string, cited: number[], truncated = false) => {
      const first = entries[cited[0] - 1];
      this.usage?.qaAnswered({ grounded: cited.length > 0, sources: entries.length, model, ms: this.now() - started,
        topic: first ? first.tags.topic || (first.kind === 'guide' ? '办事指南' : '未分类') : '', cited: cited.map(n => entries[n - 1].id) });
      this.remember(answerId, { key, question, ids: entries.map(entry => entry.id), model });
      if (!cited.length) this.log('unanswered', { question, sources: entries.map(entry => entry.id), model, answer: text.slice(0, 300) });
      emit({ type: 'done', answerId, cited, grounded: cited.length > 0, model, truncated });
    };
    if (!entries.length) {
      emit({ type: 'delta', text: NO_ANSWER });
      return finish(NO_ANSWER, '', []);
    }
    if (!this.chat) {
      const text = '问答模型尚未配置，下面是知识库中与问题最接近的条目，请展开查看。';
      emit({ type: 'delta', text });
      return finish(text, '', []);
    }
    let reply;
    try {
      reply = await this.chat.stream(buildMessages(question, entries, history), text => emit({ type: 'delta', text }), signal);
    } catch (error) {
      // A reader who closed the page is no failure of the model.
      if (!signal?.aborted) {
        this.usage?.qaFailed();
        this.log('unanswered', { question, sources: entries.map(entry => entry.id), model: this.chat.model, failed: true });
      }
      throw error;
    }
    finish(reply.text, reply.model, citedSources(reply.text, entries.length), reply.truncated);
  }

  /** 👍 / 👎 on an answer of this asker's, once. */
  feedback(key: string, body: unknown) {
    const data = object(body);
    const answer = typeof data.answerId === 'string' ? this.answers.get(data.answerId) : undefined;
    if (!answer || answer.key !== key) throw new AppError(404, '这条回答已过期，无法评价。');
    if (typeof data.helpful !== 'boolean') throw new AppError(400, '请选择有用或没用。');
    if (answer.rated) return { ok: true };
    answer.rated = true;
    const note = typeof data.note === 'string' ? data.note.trim().slice(0, 300) : '';
    this.usage?.qaRated(data.helpful);
    this.log('feedback', { question: answer.question, sources: answer.ids, model: answer.model, helpful: data.helpful, ...(note ? { note: maskNumbers(note) } : {}) });
    return { ok: true };
  }

  /** For /admin: the latest questions without a cited answer, and the latest answers rated 没用, newest first. */
  recent(limit = 20) {
    const read = (kind: 'unanswered' | 'feedback') => {
      try {
        const file = path.join(this.store.dir, 'log', `${kind}.jsonl`);
        const size = fs.statSync(file).size, start = Math.max(0, size - 512 * 1024);
        const handle = fs.openSync(file, 'r');
        try {
          const buffer = Buffer.alloc(size - start);
          fs.readSync(handle, buffer, 0, buffer.length, start);
          // A tail that starts mid-line drops that line.
          return buffer.toString('utf8').split('\n').slice(start ? 1 : 0).filter(Boolean).flatMap(line => {
            try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; }
          });
        } finally { fs.closeSync(handle); }
      } catch { return []; }
    };
    const pick = (record: Record<string, unknown>) => ({ at: String(record.at ?? ''), question: String(record.question ?? ''),
      sources: Array.isArray(record.sources) ? record.sources.map(String) : [], model: String(record.model ?? ''),
      ...(record.failed ? { failed: true } : {}), ...(typeof record.note === 'string' ? { note: record.note } : {}) });
    return {
      unanswered: read('unanswered').reverse().slice(0, limit).map(pick),
      unhelpful: read('feedback').filter(record => record.helpful === false).reverse().slice(0, limit).map(pick),
    };
  }

  /** Each id's question, for the most-cited list. */
  titles(ids: string[]): Record<string, string> {
    const entries = this.store.current()?.kb.entries ?? [];
    return Object.fromEntries(ids.map(id => [id, entries.find(entry => entry.id === id)?.question.replace(/\s+/g, ' ').slice(0, 60) ?? '（已不在知识库中）']));
  }

  private remember(id: string, answer: { key: string; question: string; ids: string[]; model: string }) {
    this.answers.set(id, answer);
    if (this.answers.size > KEEP_ANSWERS) this.answers.delete(this.answers.keys().next().value!);
  }

  /** <qa>/log/<kind>.jsonl, for the administrator to improve the knowledge base. */
  private log(kind: 'unanswered' | 'feedback', record: Record<string, unknown>) {
    try {
      const dir = path.join(this.store.dir, 'log');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const line = JSON.stringify({ at: new Date(this.now()).toISOString(), ...record,
        question: maskNumbers(String(record.question)).slice(0, MAX_QUESTION) });
      fs.appendFileSync(path.join(dir, `${kind}.jsonl`), line + '\n', { mode: 0o600 });
    } catch { /* a log that cannot be written does not stop the answer */ }
  }
}
