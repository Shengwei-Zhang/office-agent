/** 中共中央办公厅、国务院办公厅《关于严禁党政机关到风景名胜区开会的通知》（2014 年 9 月）: 21 风景名胜区 where no
 * meeting may be held (the core scenic area of each, as its overall plan draws it). Pure: the page (travel.js) and the
 * tests use it. `words` are names that mean the area wherever they are written (目的地, 报销事由, 用途 …); `places` are
 * cities or counties that mean it only as a leg's 目的地 (桂林 the city is not 漓江 the area, but a trip there is worth a
 * look); `exact` only as the whole 目的地 (华山 also names 上海's 华山路 and 华山医院). */
export const SCENIC_NOTICE = '中共中央办公厅、国务院办公厅《关于严禁党政机关到风景名胜区开会的通知》（2014 年 9 月）';

export const SCENIC_AREAS = [
  { name: '八达岭—十三陵', province: '北京', words: ['八达岭', '十三陵'] },
  { name: '承德避暑山庄外八庙', province: '河北', words: ['避暑山庄', '外八庙'], places: ['承德'] },
  { name: '五台山', province: '山西', words: ['五台山'], places: ['五台'] },
  { name: '太湖', province: '江苏', words: ['太湖'] },
  // Not 普陀 alone: 上海 has a 普陀区.
  { name: '普陀山', province: '浙江', words: ['普陀山'] },
  { name: '黄山', province: '安徽', words: ['黄山'] },
  { name: '九华山', province: '安徽', words: ['九华山'] },
  { name: '武夷山', province: '福建', words: ['武夷山'] },
  { name: '庐山', province: '江西', words: ['庐山'] },
  { name: '泰山', province: '山东', words: ['泰山'], places: ['泰安'] },
  { name: '嵩山', province: '河南', words: ['嵩山', '少林寺'], places: ['登封'] },
  { name: '武当山', province: '湖北', words: ['武当山'] },
  { name: '武陵源（张家界）', province: '湖南', words: ['武陵源', '张家界'] },
  // Not 白云 alone: 广州's 白云区 and 白云机场.
  { name: '白云山', province: '广东', words: ['白云山'] },
  { name: '桂林漓江', province: '广西', words: ['漓江', '阳朔'], places: ['桂林'] },
  { name: '三亚热带海滨', province: '海南', words: ['三亚', '亚龙湾'] },
  { name: '峨眉山—乐山大佛', province: '四川', words: ['峨眉山', '乐山大佛'], places: ['乐山', '峨眉'] },
  // Not 黄龙 in text: 杭州's 黄龙体育中心.
  { name: '九寨沟—黄龙', province: '四川', words: ['九寨沟', '九寨', '黄龙景区', '黄龙风景'], places: ['松潘'], exact: ['黄龙'] },
  { name: '黄果树', province: '贵州', words: ['黄果树'] },
  { name: '西双版纳', province: '云南', words: ['西双版纳', '版纳'], places: ['景洪'] },
  { name: '华山', province: '陕西', words: ['西岳华山', '华山景区', '华山风景'], places: ['华阴'], exact: ['华山'] },
];

/** A place as typed, without the suffixes a 目的地 often carries: 华山风景区 → 华山, 桂林市 → 桂林. */
const bare = text => text.trim().replace(/(风景名胜区|风景区|景区|市|县|区)$/, '');

/** The areas a trip names: `destinations` are the legs' 目的地 ({ text, where } each), `texts` the free text
 * (报销事由, 情况说明, 用途; { text, where } each). One row per area and place it was found, in list order. */
export function scenicMatches(destinations = [], texts = []) {
  const found = [];
  const add = (area, where, word) => {
    if (!found.some(row => row.area === area && row.where === where)) found.push({ area, where, word });
  };
  for (const area of SCENIC_AREAS) {
    for (const { text, where } of destinations) {
      const value = String(text ?? '');
      if (!value.trim()) continue;
      const word = area.words.find(item => value.includes(item)) ?? (area.places ?? []).find(item => value.includes(item))
        ?? (area.exact ?? []).find(item => bare(value) === item);
      if (word) add(area, where, word);
    }
    for (const { text, where } of texts) {
      const value = String(text ?? '');
      const word = area.words.find(item => value.includes(item));
      if (word) add(area, where, word);
    }
  }
  return found;
}

/** What the page says about the matches: one line per area, then the rule. */
export function describeScenic(matches) {
  if (!matches.length) return [];
  const areas = [...new Set(matches.map(row => row.area))];
  return [
    ...areas.map(area => `${matches.filter(row => row.area === area).map(row => `${row.where}“${row.word}”`).join('、')}：`
      + `属于严禁开会的风景名胜区“${area.name}”（${area.province}）。`),
    `依据${SCENIC_NOTICE}，不得在上述 21 个风景名胜区（以其总体规划确定的核心景区为准）召开会议，也不得借开会之机公款旅游。`
      + '如本次出差是到该地参加会议，不能报销；会议地点不在核心景区内，或出差不是为了开会，请核实。此为提示，不影响提交。',
  ];
}
