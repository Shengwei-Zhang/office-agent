import { randomBytes } from 'node:crypto';
import { AppError, object } from '../domain/job';
import type { OaHttpClient } from '../automation/http-login';
import { CreateReimbursementError, createReimbursementHttp, type HttpForm } from '../automation/http-bpm';
import { cents, fillFormHttp, HttpFillError } from '../automation/http-fill';
import { HttpSubmitError, submitFormHttp } from '../automation/http-submit';
import { readInvoicePdf } from '../infrastructure/invoice-pdf';
import { payoutFromText } from '../domain/payout';
import { Created, type FormType } from './form-routes';
import type { FormHost } from './oa-session';

/** 访问生劳务费: a 薪资系统 发放单 (外访生助研 …) becomes one 用款申请单 per person, without invoices or write-offs,
 * paid by 银行汇款 to the person's OA supplier (found by name on the page). Like the 差旅单 run, it keeps no files:
 * the 发放单 is read in memory and its 证件号 never leave payout.ts; the run lives in memory only. */

export const PAYOUT_TYPE = '访问生劳务费';
const FUNDING_CODE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const MAX_SLIP_BYTES = 8 * 1024 * 1024;
const MAX_PEOPLE = 50;

/** One person's 用款申请单 as the page sends it. */
export interface PayoutItem {
  name: string;
  amount: string;
  fundingKind: 'authorized' | 'responsible';
  fundingCode: string;
  budgetName: string;
  /** The OA supplier (银行汇款 account) whose account name is `name`. */
  supplierCode: string;
  remitPurpose: string;
  purpose: string;
  reason: string;
  attachmentCount: number;
}

export interface PayoutRun {
  id: string;
  status: 'running' | 'finished' | 'cancelled';
  action: 'save' | 'submit';
  startedAt: string;
  items: Array<{ name: string; amount: string; status: 'waiting' | 'running' | 'saved' | 'submitted' | 'needs_review' | 'failed' | 'cancelled';
    documentNumber?: string; message: string; partial?: boolean }>;
}

const text = (value: unknown, label: string, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\u0000-\u001f]/.test(value)) {
    throw new AppError(400, `${label}不能为空，且不能超过 ${max} 个字符或包含控制字符。`);
  }
  return value.trim();
};

/** The page's people, checked field by field; a mistake names the person. */
export function payoutItems(value: unknown): PayoutItem[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_PEOPLE) throw new AppError(400, `每次可做 1–${MAX_PEOPLE} 个人的用款申请单。`);
  return value.map((raw, index) => {
    const data = object(raw);
    const name = text(data.name, `第 ${index + 1} 人的姓名`, 50);
    const where = `${name}：`;
    const amount = cents(data.amount);
    if (amount === null || amount <= 0) throw new AppError(400, `${where}金额须为正数，最多两位小数。`);
    if (typeof data.fundingCode !== 'string' || !FUNDING_CODE.test(data.fundingCode)) throw new AppError(400, `${where}请选择经费。`);
    if (typeof data.supplierCode !== 'string' || !/^\d{1,20}$/.test(data.supplierCode)) throw new AppError(400, `${where}请在 OA 供应商中选择收款账户。`);
    const attachmentCount = Number(data.attachmentCount);
    if (!Number.isInteger(attachmentCount) || attachmentCount < 1 || attachmentCount > 100) throw new AppError(400, `${where}附件张数应为 1–100 的整数。`);
    return { name, amount: (amount / 100).toFixed(2), fundingKind: data.fundingKind === 'responsible' ? 'responsible' : 'authorized',
      fundingCode: data.fundingCode, budgetName: text(data.budgetName, `${where}预算项`, 100), supplierCode: data.supplierCode,
      remitPurpose: text(data.remitPurpose, `${where}汇款用途`, 100), purpose: text(data.purpose, `${where}用途`, 200),
      reason: typeof data.reason === 'string' && data.reason.trim() ? text(data.reason, `${where}报销说明`, 1000) : text(data.purpose, `${where}用途`, 200),
      attachmentCount };
  });
}

export class PayoutApi {
  private run?: PayoutRun;
  private stopRun?: () => void;

  constructor(private readonly host: FormHost) {}

  /** The 发放单 PDF read in memory: title, 单据编号, 经费卡号, 发放内容 and each person's name and 实发金额. */
  async parse(body: unknown) {
    const data = object(body);
    if (typeof data.base64 !== 'string' || data.base64.length > Math.ceil(MAX_SLIP_BYTES / 3) * 4
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data.base64)) {
      throw new AppError(400, '发放单编码无效或超过 8 MB。');
    }
    let pages: string[];
    try { pages = (await readInvoicePdf(Buffer.from(data.base64, 'base64'))).pages; }
    catch { throw new AppError(400, '发放单 PDF 无法解析（可能已加密或损坏）。'); }
    const slip = payoutFromText(pages.join('\n'));
    if (!slip) throw new AppError(400, '没有读出发放人员：请上传薪资系统导出的发放单 PDF（含“姓名”“实发金额”列）。');
    return { slip };
  }

  status(): { run: PayoutRun | null } {
    return { run: this.run ?? null };
  }

  stop(): { run: PayoutRun | null } {
    if (this.run?.status === 'running') this.stopRun?.();
    return this.status();
  }

  /** One new 用款申请单 per person, in turn on the login's request queue: filled and saved without invoices, then
   * submitted when asked. A failure stops only that person's form; the others still go. */
  start(items: PayoutItem[], action: PayoutRun['action']): { run: PayoutRun } {
    if (this.run?.status === 'running') throw new AppError(409, '已有一批访问生用款申请单正在填写，请等它完成。');
    if (action === 'submit' && process.env.OA_HTTP_SUBMIT === 'false') throw new AppError(400, 'OA_HTTP_SUBMIT=false 时访问生用款申请单只能保存。');
    const client = this.host.session();
    const run: PayoutRun = { id: randomBytes(8).toString('hex'), status: 'running', action, startedAt: new Date().toISOString(),
      items: items.map(item => ({ name: item.name, amount: item.amount, status: 'waiting', message: '等待中' })) };
    let stopped = false;
    this.run = run;
    this.stopRun = () => { stopped = true; };
    void (async () => {
      for (const [index, item] of items.entries()) {
        const row = run.items[index];
        if (stopped) { row.status = 'cancelled'; row.message = '已停止，未填写。'; continue; }
        row.status = 'running';
        this.host.formStarted(PAYOUT_TYPE);
        row.status = await this.one(client, item, action, row, () => stopped);
        this.host.formFinished(PAYOUT_TYPE, ({ saved: 'saved', submitted: 'submitted', needs_review: 'needs_review', failed: 'failed',
          cancelled: 'cancelled', waiting: 'failed', running: 'failed' } as const)[row.status], { documentNumber: row.documentNumber, action,
          reason: row.message, partial: row.partial, steps: [{ message: `${item.name} ${item.amount} 元：${row.message}` }] });
      }
      run.status = stopped ? 'cancelled' : 'finished';
    })();
    return { run };
  }

  private async one(client: OaHttpClient, item: PayoutItem, action: PayoutRun['action'], row: PayoutRun['items'][number],
    stopped: () => boolean): Promise<PayoutRun['items'][number]['status']> {
    let form: HttpForm | undefined;
    try {
      row.message = '正在新建用款申请单。';
      form = await this.host.serial(() => createReimbursementHttp(client, 'applyMoney'));
      row.documentNumber = form.documentNumber;
      const opened = form;
      await this.host.serial(() => fillFormHttp(client, opened, {
        fundingKind: item.fundingKind, fundingCode: item.fundingCode, budgetName: item.budgetName, amount: item.amount,
        attachmentCount: item.attachmentCount, purpose: item.purpose, reason: item.reason, payeeCode: item.name,
        payeeKind: 'bank', supplierCode: item.supplierCode, remitPurpose: item.remitPurpose, invoices: [], noInvoice: true,
      }, { stopped, progress: (_step, message) => { row.message = message; } }));
      if (action === 'save') { row.message = `已保存 ${opened.documentNumber}，未提交（无发票，银行汇款 ${item.amount} 元给 ${item.name}）。`; return 'saved'; }
      if (stopped()) { row.message = `已保存 ${opened.documentNumber}，用户停止，未提交。`; return 'cancelled'; }
      return await this.submit(client, opened, item, row);
    } catch (error) {
      const partial = error instanceof HttpFillError ? error.partial : Boolean(form);
      const message = error instanceof HttpFillError || error instanceof CreateReimbursementError ? error.message : '接口填写发生异常。';
      row.partial = partial;
      row.message = `已停止：${message}${partial ? '本单已写入部分内容，请在 OA 中核对或删除。' : form ? `${form.documentNumber} 仍是空单。` : ''}`;
      if ((error as { code?: string })?.code === 'authentication') this.host.reset();
      return stopped() ? 'cancelled' : 'failed';
    }
  }

  /** The saved form's submission (it must hold no invoice), then 报销单查询 as receipt; queryAdvance at most once. */
  private async submit(client: OaHttpClient, form: HttpForm, item: PayoutItem, row: PayoutRun['items'][number]) {
    try {
      await this.host.serial(() => submitFormHttp(client, form, { fundingCode: item.fundingCode, budgetName: item.budgetName, amount: item.amount,
        attachmentCount: item.attachmentCount, payeeCode: item.name, payeeKind: 'bank', supplierCode: item.supplierCode, invoiceNumbers: [],
        noInvoice: true, reason: item.reason }, { progress: (_step, message) => { row.message = message; } }));
    } catch (error) {
      const failure = error instanceof HttpSubmitError ? error : undefined;
      if (!failure?.sent) {
        row.message = `已停止：${failure?.message ?? '接口提交发生异常。'}本单 ${form.documentNumber} 已保存，未提交。`;
        return 'failed';
      }
      if (failure.code === 'rejected') { row.message = `已停止：${failure.message}本单 ${form.documentNumber} 已保存。`; return 'failed'; }
    }
    row.message = '正在“报销单查询”中核对本单状态。';
    const found = await this.host.serial(() => this.host.ownerStatus(client, form.documentNumber, '提交')).catch(() => undefined);
    if (found?.status !== '提交' || cents(found.amount) !== cents(item.amount)) {
      row.message = `${form.documentNumber}：报销单查询显示状态“${found?.status ?? '未读取到'}”，金额 ${found?.amount ?? '—'}，请在 OA 中核对。`;
      return 'needs_review';
    }
    row.message = `${form.documentNumber} 已提交，报销单查询状态“提交”，金额 ${found.amount} 元。`;
    return 'submitted';
  }
}

/** Routes under /api/oa/payout: parse a 发放单, start a run, read or stop it. */
export function payoutType(api: PayoutApi): FormType {
  return { name: PAYOUT_TYPE, route: async (method, url, body, context) => {
    switch (`${method} ${url.pathname}`) {
      case 'POST /api/oa/payout/parse': return api.parse(await body());
      case 'POST /api/oa/payout': {
        const data = object(await body());
        if (data.confirmed !== true) throw new AppError(400, '请先确认全部用款申请单信息。');
        if (!context.liveEnabled) throw new AppError(403, '真实 OA 执行未启用，请在 .env 中设置 OA_LIVE_ENABLED=true 并重启服务。');
        if (data.action !== 'save' && data.action !== 'submit') throw new AppError(400, '请选择只保存，或保存后提交流转。');
        return new Created(api.start(payoutItems(data.items), data.action));
      }
      case 'GET /api/oa/payout': return api.status();
      case 'POST /api/oa/payout/stop': return api.stop();
      default: return undefined;
    }
  } };
}
