import fs from 'node:fs';
import path from 'node:path';

/** How a form run ended that someone has to look at: failed, stopped by the user, or sent with an unclear outcome. */
export type FailureOutcome = 'failed' | 'cancelled' | 'needs_review';

/** One such run, as the administrator reads it: what, whose, the reason, and its steps. */
export interface FailureRecord {
  at: string;
  /** 报销类型: 境内差旅单, 访问生劳务费, 用款申请单. */
  type: string;
  outcome: FailureOutcome;
  /** The school account that ran it (工号), when known. */
  account?: string;
  documentNumber?: string;
  action?: 'save' | 'submit';
  /** The run's own reason, as the page shows it. */
  reason: string;
  /** Whether the form in OA holds part of the run (to check or delete there). */
  partial?: boolean;
  /** The last steps, oldest first ('HH:MM:SS message'). */
  steps: string[];
}

const LABEL: Record<FailureOutcome, string> = { failed: '失败', cancelled: '已停止', needs_review: '待核对' };
const MAX_STEPS = 40;
const MAX_TEXT = 600;
/** Months of files kept; older ones are deleted when a new month starts. */
const KEEP_MONTHS = 6;

const clip = (text: unknown, max = MAX_TEXT) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Runs that did not go through, for the administrator: one line each in the service log (journalctl), and the whole
 * record — reason and steps — in `<dir>/failures-YYYY-MM.jsonl` (0600; it names the account, the form and its amounts),
 * a file a month, KEEP_MONTHS kept. Writing never fails the caller. */
export class FailureLog {
  constructor(private readonly dir: string, private readonly now = () => new Date(), private readonly print: (line: string) => void = line => console.error(line)) {}

  record(entry: Omit<FailureRecord, 'at' | 'steps' | 'reason'> & { reason?: string; steps?: Array<{ at?: string; message: string }> }): void {
    try {
      const at = this.now();
      const steps = (entry.steps ?? []).slice(-MAX_STEPS).map(step => `${step.at ? new Date(step.at).toTimeString().slice(0, 8) : '--:--:--'} ${clip(step.message, 300)}`);
      const reason = clip(entry.reason) || clip(entry.steps?.at(-1)?.message) || '（没有记录原因）';
      const record: FailureRecord = { at: at.toISOString(), type: entry.type, outcome: entry.outcome,
        ...(entry.account ? { account: clip(entry.account, 32) } : {}), ...(entry.documentNumber ? { documentNumber: clip(entry.documentNumber, 40) } : {}),
        ...(entry.action ? { action: entry.action } : {}), reason, ...(entry.partial ? { partial: true } : {}), steps };
      this.print(`报销失败记录 [${record.type}] ${LABEL[record.outcome]}${record.documentNumber ? ` ${record.documentNumber}` : ''}`
        + `${record.account ? ` 账号 ${record.account}` : ''}${record.action ? `（${record.action === 'submit' ? '保存并提交' : '只保存'}）` : ''}：${reason}`);
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const file = this.file(at);
      const fresh = !fs.existsSync(file);
      fs.appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      if (fresh) this.prune(at);
    } catch { /* a log never fails the run it reports */ }
  }

  /** The latest records, newest first, from this month's file and the last. */
  recent(limit = 30): FailureRecord[] {
    const at = this.now();
    const months = [this.file(at), this.file(new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - 1, 1)))];
    const records: FailureRecord[] = [];
    for (const file of months) {
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { records.push(JSON.parse(line) as FailureRecord); } catch { /* a torn last line */ }
      }
    }
    // Later lines are newer: reversed first, so records of the same moment are newest first too (the sort is stable).
    return records.reverse().sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
  }

  private file(at: Date): string {
    return path.join(this.dir, `failures-${at.toISOString().slice(0, 7)}.jsonl`);
  }

  private prune(at: Date): void {
    const oldest = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - (KEEP_MONTHS - 1), 1)).toISOString().slice(0, 7);
    for (const name of fs.readdirSync(this.dir)) {
      const month = name.match(/^failures-(\d{4}-\d{2})\.jsonl$/)?.[1];
      if (month && month < oldest) fs.rmSync(path.join(this.dir, name), { force: true });
    }
  }
}
