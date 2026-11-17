const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'scenic-areas.js')).toString('base64')}`);
const dest = (...texts) => texts.map((text, index) => ({ text, where: `第 ${index + 1} 段目的地` }));
const names = rows => rows.map(row => `${row.where}:${row.area.name}`);

test('the 2014 notice lists 21 areas, by region as published', async () => {
  const { SCENIC_AREAS } = await load();
  assert.equal(SCENIC_AREAS.length, 21);
  assert.equal(new Set(SCENIC_AREAS.map(area => area.name)).size, 21);
  const count = province => SCENIC_AREAS.filter(area => area.province === province).length;
  assert.equal(count('安徽'), 2);
  assert.equal(count('四川'), 2);
});

test('a leg’s 目的地 names an area by its name, its city or county, or the bare name with 市/景区', async () => {
  const { scenicMatches } = await load();
  const found = scenicMatches(dest('张家界', '黄山市', '桂林', '泰安', '华山风景区', '登封市', '三亚')).map(row => row.area.name).sort();
  assert.deepEqual(found, ['三亚热带海滨', '华山', '嵩山', '桂林漓江', '武陵源（张家界）', '泰山', '黄山'].sort());
});

test('places that only share a name are not taken: 上海 普陀区 and 华山路, 广州 白云区, 杭州 黄龙', async () => {
  const { scenicMatches } = await load();
  assert.deepEqual(scenicMatches(dest('上海普陀区', '广州白云区', '杭州', '北京', '成都', '南京'),
    [{ text: '在华山医院开会，住华山路；杭州黄龙体育中心；白云机场转机', where: '报销说明' }]), []);
  // 华山 and 黄龙 as the whole 目的地 are the areas; 桂林 or 泰安 in the 事由 is not (only as a 目的地).
  assert.deepEqual(scenicMatches(dest('华山', '黄龙')).map(row => row.area.name), ['九寨沟—黄龙', '华山']);
  assert.deepEqual(scenicMatches([], [{ text: '赴桂林、泰安调研', where: '报销说明' }]), []);
});

test('the free text names an area by its own names: 报销说明, 情况说明, 用途', async () => {
  const { scenicMatches, describeScenic } = await load();
  const rows = scenicMatches(dest('上海'), [{ text: '参加 2026 年会（庐山）', where: '报销说明' }, { text: '九寨沟研讨会', where: '经费明细第 1 行用途' }]);
  assert.deepEqual(names(rows), ['报销说明:庐山', '经费明细第 1 行用途:九寨沟—黄龙']);
  const lines = describeScenic(rows);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /报销说明“庐山”：属于严禁开会的风景名胜区“庐山”（江西）/);
  assert.match(lines[2], /关于严禁党政机关到风景名胜区开会的通知》（2014 年 9 月）.*21 个风景名胜区.*核心景区.*请核实。此为提示，不影响提交/);
  assert.deepEqual(describeScenic([]), []);
});

test('one row per area and place, however many of its names it holds', async () => {
  const { scenicMatches } = await load();
  assert.equal(scenicMatches(dest('西双版纳景洪')).length, 1);
  assert.equal(scenicMatches(dest('峨眉山'), [{ text: '峨眉山、乐山大佛', where: '报销说明' }]).length, 2);
});
