import { AppError } from '../domain/job';
import type { ChatMessage } from '../domain/qa';

export interface ChatReply { model: string; text: string; truncated: boolean }

/** A chat model that streams its answer; `onDelta` gets each piece of text as it arrives. */
export interface ChatModel {
  readonly model: string;
  stream(messages: ChatMessage[], onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatReply>;
}

const TIMEOUT_MS = 90_000;

/** An OpenAI chat-completions endpoint (the school's GenAI gateway, DeepSeek, 通义, 智谱…). The models are tried in
 * order until one starts answering; one that fails after it started is not retried (part of it was already shown). */
export class ChatCompletions implements ChatModel {
  constructor(private readonly url: string, private readonly apiKey: string, private readonly models: string[],
    private readonly fetcher: typeof fetch = fetch) {}

  get model() { return this.models[0]; }

  async stream(messages: ChatMessage[], onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatReply> {
    let last: unknown;
    for (const model of this.models) {
      let started = false;
      try {
        return await this.once(model, messages, text => { started = true; onDelta(text); }, signal);
      } catch (error) {
        if (started || signal?.aborted) throw error;
        last = error;
      }
    }
    throw last instanceof AppError ? last : new AppError(502, '问答模型暂时无法使用，请稍后重试。');
  }

  private async once(model: string, messages: ChatMessage[], onDelta: (text: string) => void, signal?: AbortSignal): Promise<ChatReply> {
    const response = await this.fetcher(this.url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', Authorization: `Bearer ${this.apiKey}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ model, messages, stream: true, temperature: 0.2, max_completion_tokens: 2048 }),
    }).catch(error => {
      throw signal?.aborted ? error : new AppError(502, '连接问答模型失败，请检查服务器能否访问模型接口。');
    });
    if (response.status === 401 || response.status === 403) throw new AppError(502, '问答模型的密钥无效或无权使用该模型，请检查服务器配置。');
    if (response.status === 429) throw new AppError(502, '问答模型请求过于频繁，请稍后重试。');
    if (!response.ok || !response.body) throw new AppError(502, `问答模型返回错误（HTTP ${response.status}），请稍后重试。`);
    let text = '', finish = '', buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let event: { choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }> };
        try { event = JSON.parse(data); } catch { continue; }
        const choice = event.choices?.[0];
        // Only the answer: a reasoning model's thinking (reasoning_content) is not shown.
        const piece = choice?.delta?.content;
        if (typeof piece === 'string' && piece) { text += piece; onDelta(piece); }
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
    }
    if (!text.trim()) throw new AppError(502, '问答模型没有返回内容，请稍后重试。');
    return { model, text, truncated: finish === 'length' };
  }
}

/** The model from .env (QA_LLM_CHAT_URL, QA_LLM_API_KEY, QA_LLM_MODEL, QA_LLM_FALLBACK_MODEL); undefined when not set. */
export function chatFromEnv(env: NodeJS.ProcessEnv = process.env): ChatModel | undefined {
  const url = env.QA_LLM_CHAT_URL?.trim(), key = env.QA_LLM_API_KEY?.trim();
  const models = [env.QA_LLM_MODEL, env.QA_LLM_FALLBACK_MODEL].map(item => item?.trim()).filter((item): item is string => Boolean(item));
  if (!url || !key || !models.length) return undefined;
  if (!/^https:\/\//.test(url)) throw new Error('QA_LLM_CHAT_URL 必须是 https 地址。');
  return new ChatCompletions(url, key, [...new Set(models)]);
}
