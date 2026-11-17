/** The review bot's Feishu app (飞书开放平台 企业自建应用): cards and text to the one reviewer, and the reviewer's card clicks
 * and messages back over Feishu's long connection (no public address needed). The SDK is loaded only when the bot is
 * configured; tests use their own ReviewChannel. */

/** A click on a review card. `operatorId` is the clicker's open_id as Feishu states it, never something the card carries. */
export interface CardAction {
  operatorId: string;
  messageId: string;
  value: Record<string, unknown>;
  form: Record<string, unknown>;
}
/** What a click answers at once (Feishu waits 3 s): a toast, and the card to show instead. */
export interface CardAnswer { toast?: string; card?: object }

export interface ReviewHandlers {
  action(event: CardAction): Promise<CardAnswer | undefined>;
  message(operatorId: string, text: string): Promise<void>;
}

/** Everything goes to, or comes from, the reviewer. */
export interface ReviewChannel {
  start(handlers: ReviewHandlers): void;
  sendCard(card: object): Promise<string>;
  updateCard(messageId: string, card: object): Promise<void>;
  sendText(text: string): Promise<void>;
  uploadImage(bytes: Buffer): Promise<string>;
}

export interface FeishuConfig { appId: string; appSecret: string; reviewerId: string }

/** FEISHU_APP_ID / FEISHU_APP_SECRET / FEISHU_REVIEWER_OPEN_ID, all or none. */
export function feishuConfigFromEnv(env: NodeJS.ProcessEnv = process.env): FeishuConfig | undefined {
  const appId = env.FEISHU_APP_ID?.trim() ?? '', appSecret = env.FEISHU_APP_SECRET?.trim() ?? '', reviewerId = env.FEISHU_REVIEWER_OPEN_ID?.trim() ?? '';
  if (!appId && !appSecret && !reviewerId) return undefined;
  if (!/^cli_\w{4,64}$/.test(appId) || !appSecret || !/^ou_\w{8,64}$/.test(reviewerId)) {
    throw new Error('FEISHU_APP_ID（cli_ 开头）、FEISHU_APP_SECRET、FEISHU_REVIEWER_OPEN_ID（ou_ 开头）须同时正确设置。');
  }
  return { appId, appSecret, reviewerId };
}

type Lark = typeof import('@larksuiteoapi/node-sdk');

export class FeishuChannel implements ReviewChannel {
  private readonly lark: Lark;
  private readonly client: InstanceType<Lark['Client']>;

  constructor(private readonly config: FeishuConfig) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    this.lark = require('@larksuiteoapi/node-sdk') as Lark;
    this.client = new this.lark.Client({ appId: config.appId, appSecret: config.appSecret, loggerLevel: this.lark.LoggerLevel.warn });
  }

  start(handlers: ReviewHandlers): void {
    const dispatcher = new this.lark.EventDispatcher({ loggerLevel: this.lark.LoggerLevel.warn }).register({
      'card.action.trigger': async (data: Record<string, any>) => {
        const event: CardAction = {
          operatorId: String(data.operator?.open_id ?? ''), messageId: String(data.context?.open_message_id ?? data.open_message_id ?? ''),
          value: plain(data.action?.value), form: plain(data.action?.form_value),
        };
        try {
          const answer = await handlers.action(event);
          if (!answer) return {};
          return { ...(answer.toast ? { toast: { type: 'info', content: answer.toast } } : {}),
            ...(answer.card ? { card: { type: 'raw', data: answer.card } } : {}) };
        } catch (error) {
          console.error(`飞书审核卡片处理失败：${error instanceof Error ? error.message : error}`);
          return { toast: { type: 'error', content: '处理失败，请稍后重试。' } };
        }
      },
      'im.message.receive_v1': async (data: Record<string, any>) => {
        const sender = String(data.sender?.sender_id?.open_id ?? '');
        if (data.message?.message_type !== 'text') return;
        let text = '';
        try { text = String(JSON.parse(data.message.content).text ?? ''); } catch { return; }
        await handlers.message(sender, text.trim()).catch(error => console.error(`飞书消息处理失败：${error instanceof Error ? error.message : error}`));
      },
    } as never);
    const ws = new this.lark.WSClient({ appId: this.config.appId, appSecret: this.config.appSecret, loggerLevel: this.lark.LoggerLevel.warn });
    void ws.start({ eventDispatcher: dispatcher });
  }

  async sendCard(card: object): Promise<string> {
    const res = await this.client.im.v1.message.create({ params: { receive_id_type: 'open_id' },
      data: { receive_id: this.config.reviewerId, msg_type: 'interactive', content: JSON.stringify(card) } });
    const id = res?.data?.message_id;
    if (!id) throw new Error(`飞书发送卡片失败：${res?.msg ?? '没有返回消息 ID'}`);
    return id;
  }

  async updateCard(messageId: string, card: object): Promise<void> {
    const res = await this.client.im.v1.message.patch({ path: { message_id: messageId }, data: { content: JSON.stringify(card) } });
    if (res?.code) throw new Error(`飞书更新卡片失败：${res.msg}`);
  }

  async sendText(text: string): Promise<void> {
    await this.client.im.v1.message.create({ params: { receive_id_type: 'open_id' },
      data: { receive_id: this.config.reviewerId, msg_type: 'text', content: JSON.stringify({ text }) } });
  }

  async uploadImage(bytes: Buffer): Promise<string> {
    const res = await this.client.im.v1.image.create({ data: { image_type: 'message', image: bytes } }) as { image_key?: string; data?: { image_key?: string } } | null;
    const key = res?.image_key ?? res?.data?.image_key;
    if (!key) throw new Error('飞书上传图片失败。');
    return key;
  }
}

function plain(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
