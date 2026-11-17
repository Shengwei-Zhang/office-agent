import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { createApp, PAGE_PATH, QA_PAGE_PATH } from './app';
import { chatFromEnv } from '../infrastructure/llm-client';
import { loadSiteProfile } from '../infrastructure/site-profile';
import { deploymentFromEnv } from './deployment';
import { APP_VERSION } from './version';
import { FeishuChannel, feishuConfigFromEnv } from '../infrastructure/feishu';
import { botTokenFromEnv } from './bot-api';

dotenv.config();
const port = Number(process.env.PORT || 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT 必须是 1024–65535 的整数。');
const qaDaily = Number(process.env.QA_DAILY_QUESTIONS || 50);
if (!Number.isInteger(qaDaily) || qaDaily < 1) throw new Error('QA_DAILY_QUESTIONS 必须是正整数。');
const dataDir = path.resolve(process.env.OA_DATA_DIR || 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const lockFile = path.join(dataDir, 'server.lock');

// Enforce one writer/queue per local data directory, including servers on different ports.
function lock() {
  try {
    fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const pid = Number(fs.readFileSync(lockFile, 'utf8'));
    if (!Number.isInteger(pid) || pid <= 0) throw new Error('服务锁无效，请先检查是否存在其他运行实例。');
    try { process.kill(pid, 0); }
    catch (probeError) {
      if ((probeError as NodeJS.ErrnoException).code !== 'ESRCH') throw probeError;
      fs.unlinkSync(lockFile);
      fs.writeFileSync(lockFile, String(process.pid), { flag: 'wx', mode: 0o600 });
      return;
    }
    throw new Error('该数据目录已被另一服务实例使用。');
  }
}
lock();
process.once('exit', () => {
  if (fs.existsSync(lockFile) && fs.readFileSync(lockFile, 'utf8') === String(process.pid)) fs.unlinkSync(lockFile);
});
// local (default): this computer only. server: several users behind nginx on this machine (docs/deployment.md).
const deployment = deploymentFromEnv();
// 飞书报销申请 (docs/feishu-bot.md): the applicant bot's token and the review bot; one's own computer only (one school login).
const botToken = botTokenFromEnv();
const feishu = feishuConfigFromEnv();
if ((botToken || feishu) && deployment.mode !== 'local') throw new Error('飞书报销申请只能在单人模式（REIM_DEPLOYMENT=local）下运行：它使用本机 .env 中的学校账号。');
const app = createApp({ dataDir, liveEnabled: process.env.OA_LIVE_ENABLED === 'true',
  siteProfile: loadSiteProfile(process.env.OA_SITE_PROFILE), deployment, qaChat: chatFromEnv(),
  qaLimits: { perMinute: 6, perDay: qaDaily }, botToken, reviewChannel: feishu ? new FeishuChannel(feishu) : undefined,
  reviewerId: feishu?.reviewerId });
app.server.once('error', error => { console.error(error.message); process.exitCode = 1; });
// Always 127.0.0.1: on a server only the proxy on this machine reaches it.
if (deployment.allowHttp) console.warn('注意：REIM_ALLOW_HTTP=true，页面经 http 访问，学校密码在网络中不加密传输；只应在可信的内网中使用。');
app.server.listen(port, '127.0.0.1', () => {
  console.log(deployment.mode === 'server'
    ? `报销助手 v${APP_VERSION}（多用户）：${deployment.origins[0]}${PAGE_PATH}，经反向代理转发到 127.0.0.1:${port}`
    : `报销助手 v${APP_VERSION}：http://127.0.0.1:${port}${PAGE_PATH}`);
  console.log(`财务知识问答：${deployment.mode === 'server' ? deployment.origins[0] : `http://127.0.0.1:${port}`}${QA_PAGE_PATH}`);
  if (botToken) console.log('飞书报销申请：机器人接口已开启（/api/bot/）。');
  if (feishu) {
    app.review.start();
    console.log('飞书审核机器人：已连接飞书长连接，审核卡片发给 FEISHU_REVIEWER_OPEN_ID。');
  }
});
const shutdown = () => {
  app.service.shutdown();
  app.server.close();
  app.server.closeIdleConnections();
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
