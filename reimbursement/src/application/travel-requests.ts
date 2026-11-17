/** 飞书报销申请 on disk: <dataDir>/requests/<id>/request.json plus files/ holding the 票据 as handed in. Folders 0700,
 * files 0600; request.json is replaced atomically. Nothing here talks to OA. */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../domain/job';
import { EDITABLE, MAX_FILES, type RequestFile, type RequestStatus, type TravelRequest } from '../domain/travel-request';

const ID = /^R\d{6}-[0-9a-f]{4}$/;
/** Open requests (not yet with OA) an applicant may hold at once. */
const MAX_OPEN = 10;

export class RequestStore {
  constructor(private readonly root: string, private readonly now = () => new Date()) {
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  private folder(id: string): string {
    if (!ID.test(id)) throw new AppError(404, '申请不存在。');
    return path.join(this.root, id);
  }

  private write(request: TravelRequest): TravelRequest {
    const file = path.join(this.folder(request.id), 'request.json');
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(request, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
    return request;
  }

  /** A request by id, whoever asks (the reviewer's side). */
  read(id: string): TravelRequest {
    const file = path.join(this.folder(id), 'request.json');
    if (!fs.existsSync(file)) throw new AppError(404, '申请不存在。');
    return JSON.parse(fs.readFileSync(file, 'utf8')) as TravelRequest;
  }

  /** A request of this applicant; another's reads as missing. */
  own(id: string, applicant: string): TravelRequest {
    const request = this.read(id);
    if (request.applicant.id !== applicant) throw new AppError(404, '申请不存在。');
    return request;
  }

  all(): TravelRequest[] {
    return fs.readdirSync(this.root).filter(name => ID.test(name) && fs.existsSync(path.join(this.root, name, 'request.json')))
      .map(name => this.read(name)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  list(applicant: string): TravelRequest[] {
    return this.all().filter(request => request.applicant.id === applicant);
  }

  create(applicant: { id: string; name: string }): TravelRequest {
    const open = this.list(applicant.id).filter(request => EDITABLE.has(request.status) || request.status === 'pending');
    if (open.length >= MAX_OPEN) throw new AppError(409, `已有 ${open.length} 个未办完的申请，请先提交或撤销一些。`);
    const at = this.now();
    const day = at.toISOString().slice(2, 10).replace(/-/g, '');
    let id: string;
    do id = `R${day}-${randomBytes(2).toString('hex')}`; while (fs.existsSync(path.join(this.root, id)));
    fs.mkdirSync(path.join(this.root, id, 'files'), { recursive: true, mode: 0o700 });
    const stamp = at.toISOString();
    return this.write({ id, applicant, status: 'draft', createdAt: stamp, updatedAt: stamp, reason: '', explain: '', travellers: [],
      payees: [], prepaidOrders: [], files: [], history: [{ at: stamp, message: '已创建申请。' }] });
  }

  /** Changes a request in place; `note` goes to its history. */
  update(id: string, change: (request: TravelRequest) => void, note?: string): TravelRequest {
    const request = this.read(id);
    change(request);
    request.updatedAt = this.now().toISOString();
    if (note) request.history.push({ at: request.updatedAt, message: note });
    if (request.history.length > 100) request.history.splice(0, request.history.length - 100);
    return this.write(request);
  }

  setStatus(id: string, status: RequestStatus, note: string, change?: (request: TravelRequest) => void): TravelRequest {
    return this.update(id, request => { request.status = status; change?.(request); }, note);
  }

  /** Keeps a 票据 file with the request; the same content twice is refused. */
  addFile(id: string, name: string, bytes: Buffer, items: RequestFile['items']): RequestFile {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let added!: RequestFile;
    this.update(id, request => {
      if (request.files.length >= MAX_FILES) throw new AppError(409, `每个申请最多 ${MAX_FILES} 个票据文件。`);
      if (request.files.some(file => file.sha256 === sha256)) throw new AppError(409, `“${name}”与已上传的文件内容相同。`);
      const extension = (path.extname(name).toLowerCase().match(/^\.(pdf|docx|png|jpe?g)$/) ?? ['.bin'])[0];
      const stored = `${randomBytes(8).toString('hex')}${extension}`;
      fs.writeFileSync(path.join(this.folder(id), 'files', stored), bytes, { mode: 0o600, flag: 'wx' });
      added = { stored, name, sha256, size: bytes.length, items };
      request.files.push(added);
    }, `已上传票据“${name}”。`);
    return added;
  }

  removeFile(id: string, name: string): void {
    this.update(id, request => {
      const file = request.files.find(item => item.name === name);
      if (!file) throw new AppError(404, `没有名为“${name}”的票据。`);
      request.files = request.files.filter(item => item !== file);
      fs.rmSync(path.join(this.folder(id), 'files', file.stored), { force: true });
    }, `已删除票据“${name}”。`);
  }

  fileBytes(id: string, file: RequestFile): Buffer {
    if (!/^[0-9a-f]{16}\.(pdf|docx|png|jpe?g|bin)$/.test(file.stored)) throw new AppError(500, '票据文件记录无效。');
    return fs.readFileSync(path.join(this.folder(id), 'files', file.stored));
  }
}
