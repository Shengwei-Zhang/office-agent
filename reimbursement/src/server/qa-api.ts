import type { ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { AppError } from '../domain/job';
import type { QaEvent, QaService } from '../application/qa-service';
import { equalSecret } from './sessions';

/** 财务知识问答's visitors: a cookie secret and a CSRF token each, nothing else. Kept apart from the 报销助手 sessions
 * (sessions.ts), so asking questions never takes the place of a browser that is logged in to school OA. The oldest
 * idle visitor gives way at `max`; a day without a question ends one (the daily question count lasts as long). */
export class QaVisitors {
  private visitors = new Map<string, { csrf: string; lastSeen: number }>();

  constructor(private readonly max = 5000, private readonly idleMs = 86_400_000, private readonly now = () => Date.now()) {}

  /** The visitor of this cookie, or a new one (GET /api/qa/session). */
  open(cookie: string): { id: string; csrf: string; created: boolean } {
    const known = this.find(cookie);
    if (known) return { ...known, created: false };
    for (const [id, visitor] of this.visitors) if (this.now() - visitor.lastSeen > this.idleMs) this.visitors.delete(id);
    // A Map keeps insertion order and find() moves a visitor to the end: the first one is the longest idle.
    if (this.visitors.size >= this.max) this.visitors.delete(this.visitors.keys().next().value!);
    const id = randomBytes(32).toString('hex'), csrf = randomBytes(32).toString('hex');
    this.visitors.set(id, { csrf, lastSeen: this.now() });
    return { id, csrf, created: true };
  }

  /** The visitor of an API call; POSTs also need its CSRF token. */
  require(cookie: string, method: string, csrf: string): string {
    const visitor = this.find(cookie);
    if (!visitor) throw new AppError(401, '问答会话已失效，请刷新页面。');
    if (method !== 'GET' && !equalSecret(csrf, visitor.csrf)) throw new AppError(403, '请求校验失败，请刷新页面后重试。');
    return visitor.id;
  }

  get size() { return this.visitors.size; }

  private find(cookie: string): { id: string; csrf: string } | undefined {
    if (!/^[0-9a-f]{64}$/.test(cookie)) return undefined;
    const visitor = this.visitors.get(cookie);
    if (!visitor) return undefined;
    this.visitors.delete(cookie);
    if (this.now() - visitor.lastSeen > this.idleMs) return undefined;
    visitor.lastSeen = this.now();
    this.visitors.set(cookie, visitor);
    return { id: cookie, csrf: visitor.csrf };
  }
}

/** Returned when the route wrote the response itself (the streamed answer, a picture). */
export const HANDLED = Symbol('handled');

/** /api/qa/*: 财务知识问答 for one visitor (`key`, see QaVisitors); undefined for a path that is not one of them.
 * The answer streams as server-sent events, one JSON QaEvent per `data:` line, then {type:'error'} if it failed midway. */
export async function handleQaRoute(qa: QaService, method: string, url: URL, key: string, readBody: () => Promise<unknown>,
  res: ServerResponse): Promise<unknown | typeof HANDLED | undefined> {
  const route = `${method} ${url.pathname}`;
  if (route === 'GET /api/qa/status') return qa.status();
  if (route === 'GET /api/qa/entries') return qa.catalog();
  if (route === 'POST /api/qa/feedback') return qa.feedback(key, await readBody());
  const picture = method === 'GET' ? url.pathname.match(/^\/api\/qa\/media\/([\w.-]{1,80})$/)?.[1] : undefined;
  if (picture) {
    const file = qa.store.media(picture);
    if (!file) throw new AppError(404, '图片不存在。');
    res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'private, max-age=3600' });
    res.end(file.data);
    return HANDLED;
  }
  if (route === 'POST /api/qa/ask') {
    const question = qa.prepare(key, await readBody());
    const stop = new AbortController();
    res.on('close', () => { if (!res.writableEnded) stop.abort(); });
    // X-Accel-Buffering: nginx passes each event on as it comes instead of holding the whole answer.
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    const send = (event: QaEvent | { type: 'error'; message: string }) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`); };
    try {
      await qa.answer(question, send, stop.signal);
    } catch (error) {
      if (!stop.signal.aborted) send({ type: 'error', message: error instanceof AppError ? error.message : '回答失败，请稍后重试。' });
    }
    res.end();
    return HANDLED;
  }
  return undefined;
}
