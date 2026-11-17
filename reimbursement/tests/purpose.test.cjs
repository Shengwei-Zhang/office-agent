const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { cleanPurpose, meetingName, noticeExcerpt, redactForModel, purposeFromReply, tripReason } = require('../dist/domain/purpose.js');

/** public/js/purpose.js is a page module without imports: loaded here as it is served. */
const load = () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'purpose.js')).toString('base64')}`);

test('出差事由 from a notice: the meeting it names, not its first line, 关于 or 通知', () => {
  assert.equal(meetingName('某学会文件\n某学字〔2026〕12号\n关于召开2026年中国图像图形大会的通知\n各有关单位：'), '2026年中国图像图形大会');
  assert.equal(meetingName('邀请函\n尊敬的老师：\n兹定于2026年7月5日在北京召开国家自然科学基金项目答辩会，请准时参加。'), '国家自然科学基金项目答辩会');
  assert.equal(meetingName('诚邀您参加《第十届计算机视觉青年学者论坛》。'), '第十届计算机视觉青年学者论坛');
  assert.equal(meetingName('第五届全国光学工程学术研讨会会议通知\n时间：2026年8月'), '第五届全国光学工程学术研讨会');
  assert.equal(meetingName('技术交流日程安排'), undefined, 'no event word: left to the old title rule');
  assert.equal(meetingName('各位老师好\n请于本周五前提交材料。'), undefined);
});

test('出差事由: what goes to the school model has no phone, e-mail, ID or contact lines', () => {
  // Built here, so the source holds no phone, ID or mailbox for the export scan to stop at.
  const phone = ['138', '0000', '0000'].join(''), id = ['110101', '19900101', '1234'].join(''), mail = ['meeting', 'reimbursement-copilot.invalid'].join('@');
  const text = redactForModel(`关于召开某学术年会的通知\n联系人：张三 ${phone}\n会务邮箱 ${mail}\n身份证号 ${id}\n会议时间：7 月 5 日`);
  for (const secret of ['张三', phone, mail, id]) assert.ok(!text.includes(secret), secret);
  assert.match(text, /某学术年会/);
  assert.match(text, /会议时间/);
  assert.ok(redactForModel('字'.repeat(2000)).length <= 800);
});

test('出差事由: the model’s reply as one 事由, or none', () => {
  assert.equal(purposeFromReply('事由：“参加国家自然科学基金项目答辩”。\n'), '参加国家自然科学基金项目答辩');
  assert.equal(purposeFromReply('赴北京参加 ICML 2026 会议', []), '参加 ICML 2026 会议', 'a place said anyway is taken off');
  assert.equal(purposeFromReply('张三参加7月9日人机交互年会', ['张三']), '参加人机交互年会', 'names and days too');
  assert.equal(purposeFromReply('无'), undefined);
  assert.equal(purposeFromReply('无法判断'), undefined);
  assert.equal(purposeFromReply('很'.repeat(80)), undefined);
});

test('出差事由 from a 借款单 摘要: after the last “_”, the borrower’s name or ticket pinyin taken off', async () => {
  const { loanPurpose, purposeCandidates, purposeTexts } = await load();
  assert.equal(loanPurpose('携程酒店#1990000000000001北京某酒店_张三国自然项目答辩', ['张三']), '国自然项目答辩');
  assert.equal(loanPurpose('携程机票#1990000000000002上海至北京_ZHANG/SAN自然科学基金项目答辩', ['李四']), '自然科学基金项目答辩');
  assert.equal(loanPurpose('携程机票#1990000000000003上海至北京', []), '', 'no “_”: no 事由');
  assert.equal(loanPurpose('携程机票#1990000000000004上海至北京_张三', ['张三']), '', 'only the name');
  const sources = {
    documents: [{ type: 'document', title: '2026年中国图像图形大会', excerpt: '关于召开2026年中国图像图形大会的通知' }],
    ctrip: [{ remark: '携程酒店#1990000000000001北京某酒店_张三国自然项目答辩', personName: '张三' },
      { remark: '携程机票#1990000000000002上海至北京_ZHANG/SAN国自然项目答辩', personName: '张三' }],
    prepaid: [], names: ['张三'],
  };
  assert.deepEqual(purposeCandidates(sources), [{ text: '参加2026年中国图像图形大会', from: '会议通知' }, { text: '参加国自然项目答辩', from: '携程借款单摘要' }]);
  const texts = purposeTexts(sources);
  assert.ok(texts.every(text => !/张三|ZHANG|1990000000000001/.test(text)), texts.join('|'));
  assert.ok(texts.includes('借款单摘要：国自然项目答辩'));
});

test('出差事由 a 携程 document prints: 出差原因 on 商旅 documents, after the pinyin on an order page; in the 用途’s form', async () => {
  assert.equal(tripReason('预订日期： 2026年10月21日 出差原因：出差某大学参加games研讨会'), '出差某大学参加games研讨会');
  assert.equal(tripReason('订单号：1990000000000001 出差原因：参加mini3DV2025'), '参加mini3DV2025');
  assert.equal(tripReason('出差原因 : 参加人机交互年会'), '参加人机交互年会');
  assert.equal(tripReason('出差原因：参加某年会  成本中心：某学院'), '参加某年会', 'a label after it ends it');
  assert.equal(tripReason('ZHANG/SAN\nA35****47\nZHANG/SAN ICML2026;\n/'), 'ICML2026');
  assert.equal(tripReason('出差原因：无'), undefined);
  assert.equal(tripReason('订单确认单 订单号 1990000000000001'), undefined);
  const { asPurpose, purposeCandidates } = await load();
  assert.deepEqual(['ICML2026', '出差某大学参加games研讨会', '参加mini3DV2025', '国家自然科学基金项目答辩', '开展合作项目技术交流'].map(asPurpose),
    ['参加 ICML 2026 会议', '参加games研讨会', '参加mini3DV 2025', '参加国家自然科学基金项目答辩', '开展合作项目技术交流']);
  assert.deepEqual(purposeCandidates({ ctripItems: [{ tripReason: 'ICML2026' }, { tripReason: 'ICML2026' }] }), [{ text: '参加 ICML 2026 会议', from: '携程出差原因' }]);
});

test('出差事由: a notice’s excerpt keeps the lines naming the event below a long letterhead; cleanPurpose takes places off', () => {
  const text = ['某学会文件', ...Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 行抬头`), '兹定于2026年8月召开第五届全国光学工程学术研讨会', '其他说明'].join('\n');
  const excerpt = noticeExcerpt(text);
  assert.match(excerpt, /第五届全国光学工程学术研讨会/);
  assert.doesNotMatch(excerpt, /其他说明/);
  assert.equal(cleanPurpose('北京出差参加某学术年会'), '参加某学术年会');
  assert.equal(cleanPurpose('赴上海'), undefined, 'only a place: no 事由');
  assert.equal(cleanPurpose('参加北京大学合作交流'), '参加北京大学合作交流', 'a place inside a name stays');
});
