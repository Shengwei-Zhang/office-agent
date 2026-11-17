/** /api/bot/: the Feishu applicant bot's client (skills/reim/scripts/reim.mjs) on this computer. Each call carries
 * `Authorization: Bearer <REIM_BOT_TOKEN>` and names the applicant (`user`, their Feishu id); an applicant sees and changes
 * only their own requests. None of these routes writes to OA: that is the reviewer's, on Feishu (review-service.ts). */
import { AppError } from '../domain/job';
import { APPLICANT_ID } from '../domain/travel-request';
import type { ReviewService } from '../application/review-service';
import { equalSecret } from './sessions';

/** REIM_BOT_TOKEN: at least 32 characters; without it the routes do not exist. */
export function botTokenFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const token = env.REIM_BOT_TOKEN?.trim() ?? '';
  if (!token) return undefined;
  if (token.length < 32 || /\s/.test(token)) throw new Error('REIM_BOT_TOKEN 须是至少 32 个字符、不含空白的随机串（如 openssl rand -hex 32）。');
  return token;
}

export function botAuthorized(header: string | undefined, token: string): boolean {
  const given = /^Bearer (\S+)$/.exec(header ?? '')?.[1] ?? '';
  return Boolean(given) && equalSecret(given, token);
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

function userOf(value: unknown): string {
  const user = typeof value === 'string' ? value.trim() : '';
  if (!APPLICANT_ID.test(user)) throw new AppError(400, '缺少或无效的申请人标识（user）。');
  return user;
}

/** Answers a /api/bot/ route, or undefined for an unknown one. */
export async function handleBotRoute(review: ReviewService, method: string, url: URL, body: () => Promise<unknown>): Promise<unknown | undefined> {
  if (method === 'GET' && url.pathname === '/api/bot/requests') return { requests: review.list(userOf(url.searchParams.get('user'))) };
  if (method === 'POST' && url.pathname === '/api/bot/requests') {
    const data = record(await body());
    return review.create({ id: data.user, name: data.name });
  }
  const match = url.pathname.match(/^\/api\/bot\/requests\/(R\d{6}-[0-9a-f]{4})(?:\/(files|files\/remove|submit|withdraw|cancel))?$/);
  if (!match) return undefined;
  const [, id, action] = match;
  if (method === 'GET' && !action) return review.get(id, userOf(url.searchParams.get('user')));
  if (method !== 'POST') return undefined;
  const data = record(await body());
  const user = userOf(data.user);
  switch (action) {
    case undefined: return review.update(id, user, data);
    case 'files': return review.addFile(id, user, data);
    case 'files/remove': return review.removeFile(id, user, data);
    case 'submit': return review.submit(id, user);
    case 'withdraw': return review.withdraw(id, user);
    case 'cancel': return review.cancel(id, user);
    default: return undefined;
  }
}
