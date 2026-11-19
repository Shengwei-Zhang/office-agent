// Provision the enterprise bot's tenant-only form. Resume from private local state after a failed API call.
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('@larksuiteoapi/node-sdk');
const dir = path.resolve(__dirname, '../.enterprise');
const env = require('dotenv').parse(fs.readFileSync(path.join(dir, '.env')));
const file = path.join(dir, 'travel-form.json');
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const persist = () => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
};
const client = new Client({ appId: env.FEISHU_APP_ID, appSecret: env.FEISHU_APP_SECRET,
  logger: { error() {}, warn() {}, info() {}, debug() {}, trace() {} } });
const base = client.bitable.v1;
const fields = [
  { name: '申请号', type: 1, required: true, description: '填写机器人私聊中显示的申请号。' },
  { name: '报销事由', type: 1, required: true, description: '填写本次差旅的实际事由。' },
  { name: '出差人姓名', type: 1, required: true, description: '填写出差人的姓名；多人时每行一人。' },
  { name: '出差人学号', type: 1, required: true, description: '按出差人姓名的顺序填写学号，每行一个。' },
  { name: '收款人', type: 1, required: false, description: '留空默认同第一位出差人；如不同，请填写收款人信息。' },
  { name: '情况说明', type: 1, required: false, description: '如有需要补充的情况，请在此说明。' },
  { name: '票据附件', type: 17, required: false, description: 'PDF、DOCX、PNG、JPG，单个不超过 8 MB；已交给此申请的文件无需重传。' },
];
async function main() {
  if (!state.app_token) {
    const r = await base.app.create({ data: { name: '境内差旅报销收集', time_zone: 'Asia/Shanghai' } });
    state.app_token = r.data?.app?.app_token;
    if (!state.app_token) throw Error('未创建收集表');
    persist();
  }
  if (!state.table_id) {
    const r = await base.appTable.create({ path: { app_token: state.app_token }, data: { table: { name: '申请提交',
      fields: fields.map(({ name, type }) => ({ field_name: name, type })) } } });
    state.table_id = r.data?.table_id;
    if (!state.table_id) throw Error('未创建数据表');
    persist();
  }
  const target = { app_token: state.app_token, table_id: state.table_id };
  if (!state.form_id) {
    const r = await base.appTableView.create({ path: target, data: { view_name: '境内差旅报销申请', view_type: 'form' } });
    state.form_id = r.data?.view?.view_id;
    if (!state.form_id) throw Error('未创建表单视图');
    persist();
  }
  const form = { ...target, form_id: state.form_id };
  const meta = await base.appTableField.list({ path: target, params: { page_size: 100 } });
  const questions = fields.map(({ name, required, description }) => {
    const field_id = meta.data?.items?.find(f => f.field_name === name)?.field_id;
    if (!field_id) throw Error('申请提交表缺少字段：' + name + '；未更新表单字段。');
    return { field_id, required, description };
  });
  for (const { field_id, required, description } of questions) {
    await base.appTableFormField.patch({ path: { ...form, field_id }, data: { visible: true, required, description } });
  }
  await base.appTableForm.patch({ path: form, data: { name: '境内差旅报销申请', shared: true, shared_limit: 'tenant_editable',
    submit_limit_once: false, description: '请使用发起申请的飞书账号填写。点击提交后，系统将校验信息和票据，通过后交审核人办理。' } });
  const r = (await base.appTableForm.get({ path: form })).data?.form;
  if (!r?.shared || r.shared_limit !== 'tenant_editable' || !r.shared_url?.startsWith('https://')) throw Error('未获得组织内表单链接');
  state.url = r.shared_url;
  persist();
  console.log('境内差旅表单已就绪；仅向申请人发送填写链接，不共享后台数据表。');
}
main().catch(e => { console.error('配置失败：', e.response?.data?.code ?? '', (e.response?.data?.msg ?? e.message).split('http')[0]); process.exitCode = 1; });
