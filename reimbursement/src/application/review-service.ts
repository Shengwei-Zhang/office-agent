/** 飞书报销申请: applicants hand in 境内差旅 requests through the bot (server/bot-api.ts); the reviewer reviews them on Feishu
 * cards, picks the 经费 and 预算科目 and lets each go to OA as 只保存 or 提交流转. Nothing an applicant does writes to OA:
 * only a click whose operator Feishu names as the reviewer does, and then through the same HTTP fill as the page
 * (TravelApi.start), on the one school login of this computer (.env OA_USERNAME / OA_PASSWORD). */
import { AppError } from '../domain/job';
import { buildItinerary, sanitizeItems, type Itinerary, type ItineraryItem } from '../domain/itinerary';
import {
  APPLICANT_ID, assembleTravellers, buildTravelInput, EDITABLE, fileSummary, invoiceFiles, MAX_INVOICES, REQUEST_STATUSES,
  RequestInputError, requestFingerprint, requestItems, requestPatch, requestProblems, requestSummary, type CtripLoan,
  type RequestStatus, type TravelRequest,
} from '../domain/travel-request';
import type { CardAction, CardAnswer, ReviewChannel } from '../infrastructure/feishu';
import type { PageInvoice } from '../server/form-routes';
import { budgetCard, captchaCard, closedCard, fundCard, newRequestCard, type Choice } from './review-cards';
import type { RequestStore } from './travel-requests';

/** What the review needs of the school login (OaApi in production, a fake in tests). */
export interface ReviewOa {
  status(): Record<string, unknown>;
  signIn(body: unknown): Promise<unknown>;
  funds(params: URLSearchParams): Promise<{ items: Array<{ code: string; label: string }> } | undefined>;
  pageInvoices(value: unknown): Promise<PageInvoice[]>;
  ownerStatus(client: never, billCode: string): Promise<{ status: string; amount: string } | undefined>;
  session(): unknown;
  serial<T>(task: () => Promise<T>): Promise<T>;
  travel: {
    budgets(params: URLSearchParams): Promise<{ subjects: Array<{ name: string; balance?: string }> } | undefined>;
    borrows(params: URLSearchParams): Promise<{ borrows: CtripLoan[] } | undefined>;
    prepaidBorrows(params: URLSearchParams): Promise<{ borrows: CtripLoan[] } | undefined>;
    start(body: unknown, documentNumber: string | null, invoices: PageInvoice[], action: 'save' | 'submit'): { run: { id: string } };
    status(): { run: { id: string; status: string; documentNumber?: string; error?: string; events: Array<{ message: string }> } | null };
  };
}

export interface ReviewOptions {
  store: RequestStore;
  /** The review bot; without it requests can be prepared but not sent for review. */
  channel?: ReviewChannel;
  reviewerId?: string;
  /** The school login of this computer; undefined when there is none (server deployment). */
  oa: () => ReviewOa | undefined;
  liveEnabled: boolean;
  /** 票据 → items, as /api/travel/parse does (limited to a few at once by the caller). */
  parse: (name: string, bytes: Buffer) => Promise<ItineraryItem[]>;
  /** A PDF of several invoices → one PDF per invoice (job-service splitInvoicePdf). */
  split: (upload: { name: string; base64: string }) => Promise<{ parts: Array<{ name: string; base64: string }> }>;
  pollMs?: number;
}

/** The login stopped on a 验证码, now on the reviewer's screen. */
class AwaitingCaptcha extends Error {}

const FILE_NAME = /^[^/\\\u0000-\u001f]{1,120}\.(pdf|docx|png|jpe?g)$/i;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const OA_STATUS_TTL_MS = 10 * 60_000;
const RUN_LIMIT_MS = 20 * 60_000;

export class ReviewService {
  private readonly store: RequestStore;
  /** The funds of the reviewer's last 开始审核, by select value. */
  private funds = new Map<string, Choice>();
  /** Runs after the 验证码 lets the login through (the click that needed it). */
  private afterLogin?: () => Promise<void>;
  /** One OA run at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ReviewOptions) {
    this.store = options.store;
  }

  get reviewing(): boolean { return Boolean(this.options.channel && this.options.reviewerId); }

  start(): void {
    this.options.channel?.start({ action: event => this.onAction(event), message: (operator, text) => this.onMessage(operator, text) });
  }

  // ——— the applicant's side (server/bot-api.ts) ———

  private itinerary(request: TravelRequest): Itinerary | null {
    const items = sanitizeItems(requestItems(request)) ?? [];
    if (!items.length) return null;
    try { return buildItinerary(items); } catch { return null; }
  }

  /** What the bot shows: the request, a summary, what each file was read as, and what is still missing. */
  view(request: TravelRequest) {
    const itinerary = this.itinerary(request);
    const problems = EDITABLE.has(request.status) ? requestProblems(request, assembleTravellers(request, itinerary)) : [];
    return {
      request: {
        id: request.id, status: request.status, statusText: REQUEST_STATUSES[request.status], reason: request.reason, explain: request.explain,
        travellers: request.travellers, payees: request.payees, prepaidOrders: request.prepaidOrders, files: request.files.map(file => file.name),
        documentNumber: request.documentNumber ?? null, oaStatus: request.oaStatus ?? null, returnReason: request.returnReason ?? null,
        error: request.error ?? null, createdAt: request.createdAt, updatedAt: request.updatedAt,
      },
      summary: requestSummary(request, itinerary),
      files: request.files.map(fileSummary),
      suggestedReason: itinerary?.reason ?? null,
      problems,
      ready: EDITABLE.has(request.status) && !problems.length,
    };
  }

  private applicant(value: unknown): { id: string; name: string } {
    const data = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    const id = typeof data.id === 'string' ? data.id.trim() : '', name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!APPLICANT_ID.test(id)) throw new AppError(400, '申请人标识无效。');
    if (!name || name.length > 30 || /[\u0000-\u001f]/.test(name)) throw new AppError(400, '申请人姓名无效。');
    return { id, name };
  }

  private editable(id: string, user: string): TravelRequest {
    const request = this.store.own(id, user);
    if (request.status === 'pending') throw new AppError(409, '该申请正在等待审核，如需修改请先撤回。');
    if (!EDITABLE.has(request.status)) throw new AppError(409, `该申请${REQUEST_STATUSES[request.status]}，不能再修改。`);
    return request;
  }

  create(applicant: unknown) {
    return this.view(this.store.create(this.applicant(applicant)));
  }

  list(user: string) {
    return this.store.list(user).map(request => ({ id: request.id, status: request.status, statusText: REQUEST_STATUSES[request.status],
      reason: request.reason, documentNumber: request.documentNumber ?? null, oaStatus: request.oaStatus?.status ?? null,
      returnReason: request.status === 'returned' ? request.returnReason ?? null : null, updatedAt: request.updatedAt }));
  }

  /** The applicant's request; 报销单查询 is read again for one with an OA number when the login is there (never logs in). */
  async get(id: string, user: string) {
    let request = this.store.own(id, user);
    const oa = this.options.oa();
    const stale = !request.oaStatus || Date.now() - Date.parse(request.oaStatus.at) > OA_STATUS_TTL_MS;
    if (request.documentNumber && stale && oa?.status().loggedIn && ['saved', 'submitted', 'needs_review'].includes(request.status)) {
      const row = await Promise.race([
        oa.serial(() => oa.ownerStatus(oa.session() as never, request.documentNumber!)).catch(() => undefined),
        new Promise<undefined>(resolve => { (setTimeout(resolve, 8000) as unknown as NodeJS.Timeout).unref(); }),
      ]);
      if (row) request = this.store.update(id, item => { item.oaStatus = { ...row, at: new Date().toISOString() }; });
    }
    return this.view(request);
  }

  update(id: string, user: string, body: unknown) {
    this.editable(id, user);
    let patch: ReturnType<typeof requestPatch>;
    try { patch = requestPatch(body); } catch (error) {
      throw new AppError(400, error instanceof RequestInputError ? error.message : '申请内容无效。');
    }
    const fields = Object.keys(patch);
    if (!fields.length) throw new AppError(400, '没有要修改的内容。');
    return this.view(this.store.update(id, request => { Object.assign(request, patch); }, `已修改：${fields.join('、')}。`));
  }

  async addFile(id: string, user: string, body: unknown) {
    this.editable(id, user);
    const data = body && typeof body === 'object' ? body as Record<string, unknown> : {};
    const name = typeof data.name === 'string' ? data.name.trim() : '';
    if (!FILE_NAME.test(name)) throw new AppError(400, '票据须是 PDF、Word（docx）或图片（png、jpg），文件名不能包含路径。');
    if (typeof data.base64 !== 'string' || data.base64.length > Math.ceil(MAX_FILE_BYTES / 3) * 4
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.base64)) {
      throw new AppError(400, '文件编码无效或超过 8 MB。');
    }
    const bytes = Buffer.from(data.base64, 'base64');
    if (!bytes.length) throw new AppError(400, '文件是空的。');
    const items = await this.options.parse(name, bytes);
    const file = this.store.addFile(id, name, bytes, items);
    return { file: fileSummary(file), ...this.view(this.store.read(id)) };
  }

  removeFile(id: string, user: string, body: unknown) {
    this.editable(id, user);
    const name = body && typeof body === 'object' && typeof (body as Record<string, unknown>).name === 'string' ? String((body as Record<string, unknown>).name) : '';
    this.store.removeFile(id, name);
    return this.view(this.store.read(id));
  }

  /** Sends a complete request to the reviewer's Feishu. */
  async submit(id: string, user: string) {
    const request = this.editable(id, user);
    const view = this.view(request);
    if (view.problems.length) throw new AppError(400, `还不能提交审核：${view.problems.join(' ')}`);
    if (!this.reviewing) throw new AppError(503, '审核机器人未配置（FEISHU_*），暂时不能提交审核。');
    const before = request.status;
    const fingerprint = requestFingerprint(request);
    const sent = this.store.setStatus(id, 'pending', '已提交审核。', item => { item.fingerprint = fingerprint; delete item.returnReason; delete item.error; });
    try {
      const itinerary = this.itinerary(sent);
      const messageId = await this.options.channel!.sendCard(newRequestCard({ id, fingerprint }, requestSummary(sent, itinerary),
        assembleTravellers(sent, itinerary).warnings));
      return this.view(this.store.update(id, item => { item.reviewCard = messageId; }));
    } catch (error) {
      this.store.setStatus(id, before, '提交审核失败，已恢复为可修改。');
      throw new AppError(502, `没有送达审核人：${error instanceof Error ? error.message : '飞书接口错误'}`);
    }
  }

  /** Takes a pending request back to change it. */
  async withdraw(id: string, user: string) {
    const request = this.store.own(id, user);
    if (request.status !== 'pending') throw new AppError(409, `该申请${REQUEST_STATUSES[request.status]}，不需要撤回。`);
    const back = this.store.setStatus(id, 'draft', '申请人已撤回修改。', item => { delete item.fingerprint; });
    await this.closeCard(request, '已撤回', '申请人已撤回修改，修改后会重新提交审核。');
    return this.view(back);
  }

  async cancel(id: string, user: string) {
    const request = this.store.own(id, user);
    if (!EDITABLE.has(request.status) && request.status !== 'pending') throw new AppError(409, `该申请${REQUEST_STATUSES[request.status]}，不能撤销。`);
    const done = this.store.setStatus(id, 'cancelled', '申请人已撤销。', item => { delete item.fingerprint; });
    if (request.status === 'pending') await this.closeCard(request, '已撤销', '申请人已撤销该申请。');
    return this.view(done);
  }

  private async closeCard(request: TravelRequest, title: string, text: string): Promise<void> {
    if (request.reviewCard) await this.options.channel?.updateCard(request.reviewCard, closedCard(request.id, title, text)).catch(() => undefined);
  }

  // ——— the reviewer's side (Feishu cards) ———

  private async onAction(event: CardAction): Promise<CardAnswer | undefined> {
    if (!this.options.reviewerId || event.operatorId !== this.options.reviewerId) return { toast: '只有审核人可以操作。' };
    const value = event.value, action = String(value.a ?? '');
    if (action === 'captcha') return this.answerCaptcha(String(event.form.code ?? '').trim());
    const id = String(value.r ?? '');
    let request: TravelRequest;
    try { request = this.store.read(id); } catch { return { toast: '申请不存在。' }; }
    if (request.status !== 'pending' || request.fingerprint !== value.f) {
      return { toast: '该申请已处理或已修改。', card: closedCard(request.id, REQUEST_STATUSES[request.status], this.summary(request)) };
    }
    const ref = { id, fingerprint: request.fingerprint! };
    switch (action) {
      case 'return': {
        const reason = String(event.form.reason ?? '').trim().slice(0, 100);
        if (!reason) return { toast: '请填写退回原因。' };
        const returned = this.store.setStatus(id, 'returned', `审核人退回：${reason}`, item => { item.returnReason = reason; delete item.fingerprint; });
        return { toast: '已退回。', card: closedCard(id, '已退回', `${this.summary(returned)}`) };
      }
      case 'open':
        this.later(event.messageId, () => this.showFunds(ref, event.messageId));
        return { toast: '正在读取经费…' };
      case 'fund': {
        const fund = this.funds.get(String(event.form.fund ?? ''));
        if (!fund) return { toast: '请重新点“开始审核”读取经费。' };
        this.later(event.messageId, () => this.showBudgets(ref, fund, event.messageId));
        return { toast: '正在读取预算科目和借款单…' };
      }
      case 'save': case 'submit': {
        const fund = this.funds.get(String(value.fund ?? ''));
        const budget = String(event.form.budget ?? '').trim();
        if (!fund) return { toast: '请重新点“开始审核”读取经费。' };
        if (!budget) return { toast: '请选择预算科目。' };
        if (!this.options.liveEnabled) return { toast: '真实 OA 执行未启用（OA_LIVE_ENABLED=true）。' };
        const processing = this.store.setStatus(id, 'processing', action === 'submit' ? '审核通过，正在填写并提交。' : '审核通过，正在填写并保存。', item => {
          const [kind, code] = splitFund(fund.value);
          item.review = { fundingKind: kind, fundingCode: code, fundingName: fund.label, budgetName: budget, action, decidedAt: new Date().toISOString() };
        });
        this.queue = this.queue.then(() => this.process(id, event.messageId)).catch(() => undefined);
        return { toast: '已开始办理。', card: closedCard(id, '办理中', `${this.summary(processing)}\n\n经费：${fund.label}\n预算科目：${budget}\n正在${action === 'submit' ? '填写并提交' : '填写并保存'}…`, 'blue') };
      }
      default:
        return { toast: '未知操作。' };
    }
  }

  private summary(request: TravelRequest): string {
    return requestSummary(request, this.itinerary(request));
  }

  /** A slow step after the click has been answered; its failure shows on the card. */
  private later(messageId: string, task: () => Promise<void>): void {
    void task().catch(async error => {
      if (error instanceof AwaitingCaptcha) {
        this.afterLogin = task;
        return;
      }
      await this.options.channel?.sendText(`操作未完成：${error instanceof Error ? error.message : '未知错误'}`).catch(() => undefined);
    });
    void messageId;
  }

  private oa(): ReviewOa {
    const oa = this.options.oa();
    if (!oa) throw new AppError(503, '本机没有学校 OA 登录（审核机器人只在单人模式下运行）。');
    return oa;
  }

  /** The school login, from .env; a 验证码 goes to the reviewer and stops here until answered. */
  private async loggedIn(): Promise<ReviewOa> {
    const oa = this.oa();
    if (oa.status().loggedIn) return oa;
    const answer = await oa.signIn({ useSaved: true }) as { loggedIn?: boolean; captcha?: { image: string } };
    if (answer?.captcha) {
      await this.showCaptcha(answer.captcha.image);
      throw new AwaitingCaptcha();
    }
    if (!answer?.loggedIn) throw new AppError(502, '学校 OA 登录未完成。');
    return oa;
  }

  private async showCaptcha(dataUrl: string): Promise<void> {
    const bytes = Buffer.from(dataUrl.replace(/^data:image\/\w+;base64,/, ''), 'base64');
    const key = await this.options.channel!.uploadImage(bytes);
    await this.options.channel!.sendCard(captchaCard(key));
  }

  private async answerCaptcha(code: string): Promise<CardAnswer> {
    if (!/^[A-Za-z0-9]{1,10}$/.test(code)) return { toast: '请输入图中的验证码。' };
    try {
      const answer = await this.oa().signIn({ captcha: code }) as { loggedIn?: boolean; captcha?: { image: string } };
      if (answer?.captcha) {
        await this.showCaptcha(answer.captcha.image);
        return { toast: '验证码不对，已发送新的验证码。', card: closedCard('', '验证码', '验证码不对，请看新的验证码卡片。') };
      }
      const resume = this.afterLogin;
      this.afterLogin = undefined;
      if (resume) void resume().catch(error => this.options.channel?.sendText(`操作未完成：${error instanceof Error ? error.message : '未知错误'}`));
      return { toast: '已登录学校 OA。', card: closedCard('', '已登录', '已登录学校 OA。') };
    } catch (error) {
      return { toast: `登录失败：${error instanceof Error ? error.message : '未知错误'}` };
    }
  }

  private async showFunds(ref: { id: string; fingerprint: string }, messageId: string): Promise<void> {
    const oa = await this.loggedIn();
    const choices: Choice[] = [];
    for (const [kind, label] of [['authorized', '被授权'], ['responsible', '我负责']] as const) {
      const list = await oa.funds(new URLSearchParams({ kind }));
      for (const item of list?.items ?? []) choices.push({ value: `${kind}|${item.code}`, label: `${item.label}（${label}）` });
    }
    this.funds = new Map(choices.map(item => [item.value, item]));
    const request = this.store.read(ref.id);
    if (request.fingerprint !== ref.fingerprint || request.status !== 'pending') return;
    await this.options.channel!.updateCard(messageId, fundCard(ref, this.summary(request), choices));
  }

  private async loans(oa: ReviewOa, code: string) {
    const params = new URLSearchParams({ fundingCode: code });
    const ctrip = (await oa.travel.borrows(params))?.borrows ?? [];
    const prepaid = (await oa.travel.prepaidBorrows(params))?.borrows ?? [];
    return { ctrip, prepaid };
  }

  private async showBudgets(ref: { id: string; fingerprint: string }, fund: Choice, messageId: string): Promise<void> {
    const oa = await this.loggedIn();
    const [kind, code] = splitFund(fund.value);
    const subjects = (await oa.travel.budgets(new URLSearchParams({ fundingCode: code })))?.subjects ?? [];
    const { ctrip, prepaid } = await this.loans(oa, code);
    const request = this.store.read(ref.id);
    if (request.fingerprint !== ref.fingerprint || request.status !== 'pending') return;
    const invoiceCount = invoiceFiles(request).length;
    const built = buildTravelInput(request, this.itinerary(request), { fundingKind: kind, fundingCode: code, budgetName: '-', action: 'save',
      ctripLoans: ctrip, prepaidLoans: prepaid, invoiceCount });
    const choices = subjects.map(item => ({ value: item.name, label: `${item.name}${item.balance ? `（余额 ${item.balance}）` : ''}` }));
    const preferred = choices.find(item => /差旅/.test(item.value))?.value ?? (choices.length === 1 ? choices[0].value : undefined);
    await this.options.channel!.updateCard(messageId, budgetCard(ref, this.summary(request), fund, choices, preferred, built.notes, built.blockers));
  }

  /** Each invoice PDF as OA's 票夹 takes it: one PDF per invoice. */
  private async invoiceUploads(request: TravelRequest) {
    const uploads: Array<{ name: string; base64: string }> = [];
    for (const file of invoiceFiles(request)) {
      const { parts } = await this.options.split({ name: file.name, base64: this.store.fileBytes(request.id, file).toString('base64') });
      uploads.push(...parts.map(part => ({ name: part.name, base64: part.base64 })));
    }
    if (uploads.length > MAX_INVOICES) throw new AppError(400, `发票共 ${uploads.length} 张，每张差旅单最多 ${MAX_INVOICES} 张。`);
    return uploads;
  }

  /** The approved request filled (and submitted) in OA; the outcome goes to the request and the card. */
  private async process(id: string, messageId: string): Promise<void> {
    let request = this.store.read(id);
    const review = request.review!;
    const finish = async (status: RequestStatus, note: string, change?: (item: TravelRequest) => void) => {
      request = this.store.setStatus(id, status, note, change);
      const template = status === 'submitted' ? 'green' : status === 'saved' ? 'blue' : status === 'pending' ? 'orange' : 'red';
      await this.options.channel?.updateCard(messageId, closedCard(id, REQUEST_STATUSES[status], `${this.summary(request)}\n\n${note}`, template))
        .catch(() => undefined);
    };
    try {
      const oa = await this.loggedIn();
      const { ctrip, prepaid } = await this.loans(oa, review.fundingCode);
      const invoices = await oa.pageInvoices(await this.invoiceUploads(request));
      const built = buildTravelInput(request, this.itinerary(request), { fundingKind: review.fundingKind, fundingCode: review.fundingCode,
        budgetName: review.budgetName, action: review.action, ctripLoans: ctrip, prepaidLoans: prepaid, invoiceCount: invoices.length });
      if (built.blockers.length) throw new AppError(400, built.blockers.join('；'));
      const { run } = oa.travel.start(built.input, null, invoices, review.action);
      const started = Date.now();
      let current = oa.travel.status().run;
      while (current?.id === run.id && current.status === 'running') {
        if (Date.now() - started > RUN_LIMIT_MS) throw new AppError(504, '填写超过 20 分钟仍未结束，请在 OA 中核对。');
        await new Promise(resolve => setTimeout(resolve, this.options.pollMs ?? 1500));
        current = oa.travel.status().run;
      }
      if (!current || current.id !== run.id) throw new AppError(500, '没有找到本次填写的结果，请在 OA 中核对。');
      const last = current.events.at(-1)?.message ?? '';
      const outcome: RequestStatus = current.status === 'submitted' ? 'submitted' : current.status === 'completed' ? 'saved'
        : current.status === 'needs_review' ? 'needs_review' : 'failed';
      const doc = current.documentNumber;
      await finish(outcome, `${doc ? `OA 单号 ${doc}。` : ''}${last}`, item => {
        if (doc) item.documentNumber = doc;
        if (outcome === 'failed' || outcome === 'needs_review') item.error = current!.error ?? last;
        delete item.fingerprint;
      });
    } catch (error) {
      if (error instanceof AwaitingCaptcha) {
        // Back to the reviewer: after logging in, 开始审核 again.
        await finish('pending', '学校 OA 需要重新登录：请先完成验证码卡片，再给本机器人发“待审”取回新的审核卡片。', item => { delete item.review; });
        return;
      }
      const message = error instanceof Error ? error.message : '办理失败。';
      await finish('failed', `办理失败：${message}`, item => { item.error = message; delete item.fingerprint; });
    }
  }

  private async onMessage(operator: string, text: string): Promise<void> {
    if (!this.options.reviewerId || operator !== this.options.reviewerId) return;
    const channel = this.options.channel!;
    if (/^(待审|待审核|列表)$/.test(text)) {
      const pending = this.store.all().filter(request => request.status === 'pending');
      if (!pending.length) return channel.sendText('没有待审核的申请。');
      for (const request of pending) {
        const itinerary = this.itinerary(request);
        const messageId = await channel.sendCard(newRequestCard({ id: request.id, fingerprint: request.fingerprint! }, requestSummary(request, itinerary),
          assembleTravellers(request, itinerary).warnings));
        this.store.update(request.id, item => { item.reviewCard = messageId; });
      }
      return;
    }
    if (/^登录$/.test(text)) {
      try {
        await this.loggedIn();
        return channel.sendText('已登录学校 OA。');
      } catch (error) {
        if (error instanceof AwaitingCaptcha) return;
        return channel.sendText(`登录失败：${error instanceof Error ? error.message : '未知错误'}`);
      }
    }
    return channel.sendText('可用命令：“待审”重新发送所有待审核申请的卡片；“登录”登录学校 OA。');
  }
}

function splitFund(value: string): ['authorized' | 'responsible', string] {
  const [kind, ...rest] = value.split('|');
  return [kind === 'responsible' ? 'responsible' : 'authorized', rest.join('|')];
}
