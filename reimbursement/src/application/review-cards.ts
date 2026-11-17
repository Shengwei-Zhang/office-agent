/** The reviewer's Feishu cards (卡片 JSON 2.0). The applicant's words are shown as plain text only, never as markdown, so
 * nothing they type becomes a link or a button. Every button carries the request id and the fingerprint it was made for. */

export interface Choice { value: string; label: string }
type Template = 'blue' | 'green' | 'orange' | 'red' | 'grey';

const plain = (content: string) => ({ tag: 'plain_text', content });
const div = (content: string) => ({ tag: 'div', text: plain(content.slice(0, 3000)) });
const card = (title: string, template: Template, elements: object[]) => ({
  schema: '2.0', config: { update_multi: true, width_mode: 'fill' },
  header: { title: plain(title.slice(0, 100)), template }, body: { elements },
});
function button(text: string, name: string, value: Record<string, string>, type: 'primary' | 'default' | 'danger' = 'default', submit = false) {
  return { tag: 'button', name, text: plain(text), type, width: 'default', ...(submit ? { form_action_type: 'submit' } : {}),
    behaviors: [{ type: 'callback', value }] };
}
const options = (choices: Choice[]) => choices.slice(0, 100).map(item => ({ text: plain(item.label.slice(0, 100)), value: item.value }));

export interface CardRef { id: string; fingerprint: string }
const ref = (request: CardRef, extra: Record<string, string> = {}) => ({ r: request.id, f: request.fingerprint, ...extra });

function returnForm(request: CardRef) {
  return { tag: 'form', name: 'return_form', elements: [
    { tag: 'input', name: 'reason', required: true, max_length: 100, placeholder: plain('退回原因（申请人会看到），如：缺少住宿发票') },
    button('退回给申请人', 'return', ref(request, { a: 'return' }), 'danger', true),
  ] };
}

/** A new request: what was handed in, and a button that logs in to OA (if needed) and lists the 经费. */
export function newRequestCard(request: CardRef, summary: string, warnings: string[]) {
  return card(`待审核：境内差旅 ${request.id}`, 'blue', [
    div(summary),
    ...(warnings.length ? [div(`请注意：\n${warnings.map(item => `· ${item}`).join('\n')}`)] : []),
    button('开始审核（读取经费）', 'open', ref(request, { a: 'open' }), 'primary'),
    returnForm(request),
  ]);
}

/** Step 1: the 经费 to charge. */
export function fundCard(request: CardRef, summary: string, funds: Choice[]) {
  return card(`审核：境内差旅 ${request.id}`, 'blue', [
    div(summary),
    funds.length
      ? { tag: 'form', name: 'fund_form', elements: [
        { tag: 'select_static', name: 'fund', required: true, width: 'fill', placeholder: plain('选择经费'), options: options(funds) },
        button('下一步：选择预算科目', 'fund', ref(request, { a: 'fund' }), 'primary', true),
      ] }
      : div('没有读到可用的经费（被授权的项目、我负责的项目均为空）。'),
    ...(funds.length > 100 ? [div(`经费共 ${funds.length} 个，只列出前 100 个；其余请在网页版办理。`)] : []),
    returnForm(request),
  ]);
}

/** Step 2: the 预算科目, what the fund's loans mean for the request, then 提交 or 只保存. */
export function budgetCard(request: CardRef, summary: string, fund: Choice, subjects: Choice[], preferred: string | undefined,
  notes: string[], blockers: string[]) {
  const go = !blockers.length && subjects.length;
  return card(`审核：境内差旅 ${request.id}`, go ? 'blue' : 'orange', [
    div(summary),
    div(`经费：${fund.label}`),
    ...(notes.length ? [div(notes.map(item => `· ${item}`).join('\n'))] : []),
    ...(blockers.length ? [div(`无法按此经费办理：\n${blockers.map(item => `· ${item}`).join('\n')}`)] : []),
    ...(go ? [{ tag: 'form', name: 'budget_form', elements: [
      { tag: 'select_static', name: 'budget', required: true, width: 'fill', placeholder: plain('选择预算科目'), options: options(subjects),
        ...(preferred ? { initial_option: preferred } : {}) },
      button('批准并提交流转', 'submit', ref(request, { a: 'submit', fund: fund.value }), 'primary', true),
      button('只保存到 OA', 'save', ref(request, { a: 'save', fund: fund.value }), 'default', true),
    ] }] : subjects.length ? [] : [div('该经费下没有可用于境内差旅单的预算科目。')]),
    button('重新选择经费', 'restart', ref(request, { a: 'open' })),
    returnForm(request),
  ]);
}

/** A request the reviewer is done with (or that changed meanwhile): no buttons. */
export function closedCard(id: string, title: string, text: string, template: Template = 'grey') {
  return card(id ? `${title}：境内差旅 ${id}` : title, template, [div(text)]);
}

/** The school login's 验证码. */
export function captchaCard(imageKey: string) {
  return card('学校 OA 登录需要验证码', 'orange', [
    { tag: 'img', img_key: imageKey, alt: plain('验证码'), preview: false },
    { tag: 'form', name: 'captcha_form', elements: [
      { tag: 'input', name: 'code', required: true, max_length: 10, placeholder: plain('输入图中的验证码') },
      button('登录', 'captcha', { a: 'captcha' }, 'primary', true),
    ] },
  ]);
}
