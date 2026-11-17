const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { PDFDocument } = require('pdf-lib');
const { abroadFlight, trainFromXml, flightFromRows, flightsFromRows, flightItineraryFromText, flightConfirmationFromText, ctripTravelDocuments, orderInformationFromText, ctripHotelFromText, ctripHotelDetailFromText, hotelFromText, invoiceFromText, buildItinerary, sanitizeItems, stationCity }
  = require('../dist/domain/itinerary.js');
const { parseItineraryFile, docxText } = require('../dist/infrastructure/itinerary-files.js');

// Synthetic documents shaped like the 2026-10-22 samples (no real tickets are stored here).
const railXml = ({ name = '张三', from = '长沙南', to = '上海虹桥', train = 'G252', date = '2026-04-08', time = '18:40', fare = '786.00',
  business = '售', refunded = '' } = {}) => `<?xml version="1.0" encoding="UTF-8"?><xbrl xmlns:rai="http://xbrl.mof.gov.cn/taxonomy/2021-11-30/rai">
<rai:TypeOfVoucher contextRef="c">电子发票（铁路电子客票）</rai:TypeOfVoucher>
<rai:ElectronicInvoiceRailwayETicketNumber contextRef="c">26429165818000000001</rai:ElectronicInvoiceRailwayETicketNumber>
<rai:DateOfIssue contextRef="c">2026-09-19</rai:DateOfIssue>
<rai:TypeOfBusiness contextRef="c">${business}</rai:TypeOfBusiness><rai:DepartureStation contextRef="c">${from}</rai:DepartureStation>
<rai:DestinationStation contextRef="c">${to}</rai:DestinationStation><rai:TrainNumber contextRef="c">${train}</rai:TrainNumber>
<rai:TravelDate contextRef="c">${date}</rai:TravelDate><rai:DepartureTime contextRef="c">${time}</rai:DepartureTime>
<rai:SeatLevel contextRef="c">一等座</rai:SeatLevel><rai:Fare contextRef="c" unitRef="CNY" decimals="2">${fare}</rai:Fare>
${refunded ? `<rai:AmountRefunded contextRef="c" unitRef="CNY">${refunded}</rai:AmountRefunded>` : '<rai:AmountRefunded contextRef="c" xsi:nil="true"/>'}
<rai:Name contextRef="c">${name}</rai:Name></xbrl>`;
const flightRows = ({ order = '1990000000000031', booked = '2026 4 6 16:00:07', out = '4 7 21:20 PVG T2', back = '4 7 23:30 CSX T2',
  number = 'CZ3970', prices = ['700', '530', '50', '120', '23'] } = {}) => ['&', '/ /', `- :${order}`, booked,
  ...prices.map((price, index) => `${index === 1 ? '3.9 ' : ''}¥${price}x1`), '&', out.split(' ').slice(0, 2).join(' ') + '  - ', out,
  `2h10m ${number} 320( ) (Q)`, back, '1101***********001', 'Copyright©1999-2026,ctrip.com.all rightsreserved.'];
const IHG_FOLIO = `Conf No. : 18082390\n Yi Teacher Room No. : 2801\nArrival : 04-07-26\nDeparture : 04-08-26\nTeacher, Yi\nINFORMATION INVOICE
04-07-26 Room Charge 416.00\nTotal 416.00 0.00\nBalance 416.00 CNY`;
const OPERA_FOLIO = `~{[G#:131354|RN:0926|GA:2026-06-09|GD:2026-06-10|GF:Lan|GN:Xu]}\nYi Teacher 到店日期/Arrival : 09/06/2026
教师乙 离店日期/Departure : 10/06/2026\n总计/Total 432.01 0.00\n应付总额/Balance 432.01 人民币/CNY`;
const OCR_FOLIO = `结账单\n客人姓名Name： 张三 到达日期ARRIVAL :2026/06/17 23:59:59\n公司 Company 离开日期 DEPARTURE\n:\n：2026/06/1910:25:04
小计 Subtotal 990.00 0.00\n总额Total 990.00 0.00\n余额Balance 990.00`;

test('a 铁路电子客票 is read from its embedded XBRL; stations become cities', () => {
  const item = trainFromXml(railXml(), 'g252.pdf');
  assert.deepEqual({ ...item }, { type: 'train', file: 'g252.pdf', passenger: '张三', number: 'G252', date: '2026-04-08', time: '18:40',
    fromStation: '长沙南', toStation: '上海虹桥', from: '长沙', to: '上海', fare: '786.00', seat: '一等座',
    invoiceNumber: '26429165818000000001', refund: false, issued: '2026-09-19' });
  assert.equal(trainFromXml(railXml({ business: '退' }), 'x').refund, true);
  assert.equal(trainFromXml(railXml({ refunded: '120.00' }), 'x').refund, true);
  assert.equal(trainFromXml('<rai:TypeOfVoucher>增值税电子普通发票</rai:TypeOfVoucher>', 'x'), undefined);
  assert.deepEqual(['北京南', '南京南', '济南', '西安北', '上海站'].map(stationCity), ['北京', '南京', '济南', '西安', '上海']);
});

test('a 携程 flight page gives date, airports and 总支付 = every charge after the subtotal line', () => {
  const item = flightFromRows(flightRows(), 'cz3970.pdf');
  assert.deepEqual({ ...item }, { type: 'flight', file: 'cz3970.pdf', order: '1990000000000031', number: 'CZ3970', date: '2026-04-07',
    time: '21:20', arriveDate: '2026-04-07', arriveTime: '23:30', fromCode: 'PVG', toCode: 'CSX', from: '上海', to: '长沙', total: '723.00', orderAmount: true });
  // 1170 subtotal; 1050 + 50 + 70 + 40 + 23 = 1233, the 携程借款单 amount.
  assert.equal(flightFromRows(flightRows({ prices: ['1170', '1050', '50', '70', '40', '23'] }), 'x').total, '1233.00');
  // 9C (春秋) starts with a digit; an arrival after midnight moves to the next day; December bookings fly next year.
  const late = flightFromRows(flightRows({ booked: '2026 12 20 10:00:00', out: '1 4 22:55 WEH', back: '1 5 00:45 PVG T2', number: '9C6390' }), 'x');
  assert.deepEqual([late.number, late.date, late.arriveDate, late.from, late.to], ['9C6390', '2027-01-04', '2027-01-05', '威海', '上海']);
  // A refund page has no airports: kept as flight_other, never a leg.
  assert.equal(flightFromRows(flightRows({ out: '6 9  -  21:10-23:00 1h50m', back: '' }), 'x').type, 'flight_other');
  assert.equal(flightFromRows(['no order here', 'ctrip.com'], 'x'), undefined);
});

test('a 携程 order page of two flights gives both, the order’s 总支付 on the first; a whole-hour duration (“2h”) is read too', () => {
  const rows = ['&', 'ZHANG/SAN', '/ /', '- :1990000000000009', '2026 7 7 16:22:15', '¥3391x1', '¥2380x1', '¥1011x1', '¥110x1', '&',
    '7 9  - ', '7 9 10:55 SHA T1', '2h5m OZ3625 330-300( )', '7 9 14:00 GMP', '7 10  - ', '7 10 10:45 ICN T2', '2h OZ363 330-300( )',
    '7 10 11:45 PVG T2', 'Copyright©1999-2026,ctrip.com.all rightsreserved.'];
  const flights = flightsFromRows(rows, 'two.pdf');
  assert.deepEqual(flights.map(item => [item.type, item.number, item.date, item.time, item.fromCode, item.toCode, item.arriveTime, item.total, Boolean(item.orderAmount)]),
    [['flight', 'OZ3625', '2026-07-09', '10:55', 'SHA', 'GMP', '14:00', '3501.00', true], ['flight', 'OZ363', '2026-07-10', '10:45', 'ICN', 'PVG', '11:45', '', false]]);
  assert.equal(flightFromRows(rows, 'two.pdf').number, 'OZ3625');
  // One flight number short of the ends: not guessed, the order stays unread.
  assert.equal(flightsFromRows(rows.filter(row => !row.startsWith('2h OZ363')), 'x')[0].type, 'flight_other');
});

test('境外 flights (Seoul, 港澳台…) are no legs of a 境内差旅单: their order is left out whole, with a note; domestic ones stay', () => {
  const rows = ['&', '- :1990000000000009', '2026 7 7 16:22:15', '¥3391x1', '¥2380x1', '¥1011x1', '¥110x1', '&',
    '7 9 10:55 SHA T1', '2h5m OZ3625 330-300( )', '7 9 14:00 GMP', '7 10 10:45 ICN T2', '2h OZ363 330-300( )', '7 10 11:45 PVG T2', 'ctrip.com'];
  const abroad = flightsFromRows(rows, 'icml.pdf');
  assert.deepEqual(abroad.map(item => [item.from, item.to, abroadFlight(item)]), [['上海', '首尔', true], ['首尔', '上海', true]]);
  assert.equal(abroadFlight({ from: '上海', to: '香港', fromCode: '', toCode: '' }), true, '港澳台 by city');
  const { MAINLAND_AIRPORTS, ABROAD_AIRPORTS } = require('../dist/domain/airports.js');
  assert.ok(Object.keys(MAINLAND_AIRPORTS).length >= 260 && Object.keys(ABROAD_AIRPORTS).length >= 3500);
  assert.deepEqual(['PVG', 'TFU', 'YIW', 'NGQ', 'KHG'].map(code => MAINLAND_AIRPORTS[code]), ['上海', '成都', '义乌', '阿里', '喀什']);
  assert.ok(Object.keys(MAINLAND_AIRPORTS).every(code => !Object.hasOwn(ABROAD_AIRPORTS, code)), 'no code in both');
  const flight = (fromCode, toCode) => ({ from: '', to: '', fromCode, toCode });
  assert.deepEqual([flight('SHA', 'ICN'), flight('PVG', 'HKG'), flight('LAX', 'JFK'), flight('PVG', 'YIW'), flight('PVG', 'QQQ')].map(abroadFlight),
    [true, true, true, false, false], 'a code in neither table is no 境外 flight (it is flagged as unknown instead)');
  assert.equal(abroadFlight({ from: '台州', to: '上海', fromCode: 'HYN', toCode: 'SHA' }), false);
  const home = flightFromRows(flightRows(), 'cz3970.pdf');
  assert.equal(abroadFlight(home), false);
  const trip = buildItinerary([...abroad, home]);
  assert.deepEqual(trip.groups.flatMap(group => group.legs.map(leg => `${leg.startAddress}→${leg.arriveAddress}`)), ['上海→长沙']);
  assert.ok(!trip.ctripDocuments.some(item => item.order === '1990000000000009'), 'its 携程借款单 is not matched');
  assert.ok(trip.warnings.some(text => /“icml\.pdf”（携程订单 1990000000000009）含境外航段，不计入境内差旅单/.test(text)), trip.warnings.join('|'));
  assert.ok(!trip.warnings.some(text => /不在城市对照表/.test(text)));
});

test('hotel folios: IHG (MM-DD-YY), Opera (ISO header) and an OCR folio (year first, run into the time)', () => {
  const ihg = hotelFromText(IHG_FOLIO, 'ihg.pdf');
  assert.deepEqual([ihg.guest, ihg.amount], ['Yi Teacher', '416.00']);
  assert.deepEqual(ihg.alternatives, [{ arrival: '2026-07-04', departure: '2026-08-04' }, { arrival: '2026-04-07', departure: '2026-04-08' }],
    'day- and month-first are both possible until the trip decides');
  assert.deepEqual(['arrival', 'departure', 'nights', 'amount', 'guest'].map(key => hotelFromText(OPERA_FOLIO, 'x')[key]),
    ['2026-06-09', '2026-06-10', 1, '432.01', '教师乙']);
  const ocr = hotelFromText(OCR_FOLIO, 'x');
  assert.deepEqual([ocr.arrival, ocr.departure, ocr.nights, ocr.amount, ocr.guest, ocr.alternatives], ['2026-06-17', '2026-06-19', 2, '990.00', '张三', undefined]);
  assert.equal(hotelFromText('电子发票 价税合计 ¥466.00', 'x'), undefined);
});

test('住宿 and 会议 invoices are told apart by their items', () => {
  assert.equal(invoiceFromText('电子发票（普通发票）\n*生产生活服务*代订住宿\n名称：上海科技大学\n名称：某旅行社', 'h.pdf', '466.00').type, 'hotel_invoice');
  assert.equal(invoiceFromText('电子发票\n*现代服务*会议费\n开票日期：2026年08月10日', 'm.pdf', '1200.00').date, '2026-08-10');
  assert.equal(invoiceFromText('电子发票\n*信息技术服务*软件', 'x.pdf', '99.00'), undefined);
  assert.equal(invoiceFromText('电子发票\n发票号码：26312000000123456789\n*运输服务*客运服务费', 't.pdf', '58.00').type, 'other_invoice');
  assert.equal(invoiceFromText('电子发票（航空运输电子客票行程单）\n发票号码：26312000000123456780\n电子客票号码 7841234567890', 'f.pdf', '723.00').type,
    'flight_invoice');
});

test('buildItinerary: legs in time order, the trip\'s days and the hotel invoice on the first leg, orders for 携程借款单', () => {
  const items = [
    trainFromXml(railXml(), 'g252.pdf'),
    flightFromRows(flightRows(), 'cz3970.pdf'),
    hotelFromText(IHG_FOLIO, 'ihg.pdf'),
    invoiceFromText('电子发票\n代订住宿', 'hotel.pdf', '466.00'),
    { type: 'document', file: 'notice.docx', title: '技术交流日程安排' },
    { type: 'unknown', file: 'photo.png', reason: '图片经 OCR 识别后未能识别。' },
  ];
  const trip = buildItinerary(items);
  assert.equal(trip.groups.length, 1, 'the flight joins the only rail passenger');
  assert.equal(trip.groups[0].passenger, '张三');
  assert.deepEqual(trip.groups[0].legs.map(leg => [leg.startDate, leg.startAddress, leg.arriveAddress, leg.vehicle, leg.trafficExpense,
    leg.travelDays, leg.hotelExpense]), [['2026-04-07', '上海', '长沙', 'aircraft', '723.00', 2, '466.00'], ['2026-04-08', '长沙', '上海', 'train', '786.00', 0, '']]);
  assert.deepEqual(trip.ctripOrders, ['1990000000000031']);
  assert.equal(trip.reason, '技术交流日程安排');
  assert.ok(trip.warnings.some(text => /按酒店发票填 466\.00 元；水单金额为 416\.00/.test(text)), 'invoice beats folio, and the gap is shown');
  assert.ok(trip.warnings.some(text => /photo\.png/.test(text)));
  assert.equal(items[2].arrival, '2026-04-07', 'the folio reading inside the trip is kept');
});

test('buildItinerary: another invoice goes to the first leg\'s 其他; an airline 行程单 is not counted again', () => {
  const trip = buildItinerary([flightFromRows(flightRows(), 'cz3970.pdf'),
    { type: 'other_invoice', file: 'taxi.pdf', amount: '58.00', seller: '某出租车公司', date: '2026-04-07' },
    { type: 'flight_invoice', file: 'itinerary.pdf', amount: '723.00', seller: '某航空公司', date: '2026-04-07' }]);
  const legs = trip.groups[0].legs;
  assert.deepEqual(legs.map(leg => [leg.trafficExpense, leg.otherAmount]), [['723.00', '58.00']]);
  assert.ok(trip.warnings.some(text => /taxi\.pdf.*58\.00 元已填入第一段的“其他”/.test(text)));
  assert.ok(!trip.warnings.some(text => /itinerary\.pdf/.test(text)));
});

test('buildItinerary flags what needs a person: folio-only hotels, gaps, two trips, refunds, overnight arrivals', () => {
  const folioOnly = buildItinerary([flightFromRows(flightRows(), 'a.pdf'), hotelFromText(OPERA_FOLIO.replace(/2026-06-09/, '2026-04-07')
    .replace(/2026-06-10/, '2026-04-08'), 'f.pdf'), trainFromXml(railXml(), 't.pdf')]);
  assert.equal(folioOnly.groups[0].legs[0].hotelExpense, '432.01');
  assert.ok(folioOnly.warnings.some(text => /没有识别到酒店发票.*以酒店发票金额为准/.test(text)));

  const gap = buildItinerary([trainFromXml(railXml({ from: '上海虹桥', to: '长沙南', date: '2026-04-07', time: '08:00' }), 'a.pdf'),
    trainFromXml(railXml({ from: '南京南', to: '上海虹桥', date: '2026-04-20' }), 'b.pdf'),
    trainFromXml(railXml({ business: '退' }), 'c.pdf'),
    { type: 'flight_other', file: 'r.pdf', order: '1990000000000032', total: '912.00' }]);
  assert.equal(gap.groups[0].legs.length, 2, 'the refunded ticket gives no leg');
  // The 退改 page: no leg, its order kept apart from the flights' for the 携程借款单 match.
  assert.deepEqual(gap.ctripOrders, []);
  assert.deepEqual(gap.ctripChanges, [{ order: '1990000000000032', total: '912.00', file: 'r.pdf' }]);
  const withFlight = buildItinerary([flightFromRows(flightRows(), 'a.pdf'),
    { type: 'flight_other', file: 'r.pdf', order: flightFromRows(flightRows(), 'a.pdf').order, total: '100.00' }]);
  assert.deepEqual(withFlight.ctripChanges, [], 'a 退改 page of a flight read is written off with the flight');
  // Its fee is never put on a leg by itself: 无行程信息，无法匹配, and the user is asked for the order's flight document.
  assert.deepEqual(gap.groups[0].legs.map(leg => leg.otherAmount), ['', '']);
  assert.ok(gap.warnings.some(text => /“r\.pdf”（携程订单 1990000000000032 的订单页，没有读出航班 912\.00 元）：没有该订单的航班信息，退改费用 912\.00 元，选择经费、在冲借款中找到该订单后计入“其他”（默认第一段，可在下方改）；这笔是机票款时可按借款单补一段行程/.test(text)));
  assert.equal(withFlight.groups[0].legs[0].otherAmount, '');
  for (const pattern of [/长沙 到达后下一段从 南京 出发/, /相隔 13 天/, /c\.pdf.*退票/, /1990000000000032/]) {
    assert.ok(gap.warnings.some(text => pattern.test(text)), String(pattern));
  }
  const late = buildItinerary([flightFromRows(flightRows({ out: '7 3 20:04 PVG T1', back: '7 3 21:29 WEH' }), 'o.pdf'),
    flightFromRows(flightRows({ order: '1990000000000034', out: '7 4 22:55 WEH', back: '7 5 00:45 PVG T2', number: '9C6390' }), 'b.pdf')]);
  assert.equal(late.groups[0].passenger, null);
  assert.equal(late.groups[0].legs[0].travelDays, 3);
  assert.ok(late.warnings.some(text => /00:45 次日到达/.test(text)));
  assert.match(buildItinerary([]).warnings[0], /没有识别出火车票或机票/);
});

test('sanitizeItems keeps well-formed items only', () => {
  const good = [trainFromXml(railXml(), 'a.pdf'), hotelFromText(IHG_FOLIO, 'b.pdf')];
  assert.equal(sanitizeItems(JSON.parse(JSON.stringify(good))).length, 2);
  assert.deepEqual(sanitizeItems(JSON.parse(JSON.stringify(good)))[1].alternatives.length, 2);
  for (const bad of [[{ type: 'script' }], [{ ...good[0], fare: '1e9' }], [{ ...good[0], date: 'tomorrow' }], [{ ...good[0], file: 'a\nb' }], {}, null]) {
    assert.equal(sanitizeItems(bad), undefined, JSON.stringify(bad).slice(0, 60));
  }
});

/** A .docx holding only word/document.xml, stored or deflated. */
function docx(paragraphs, deflate = true) {
  const xml = Buffer.from(`<w:document><w:body>${paragraphs.map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`);
  const data = deflate ? zlib.deflateRawSync(xml) : xml;
  const name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const body = Buffer.concat([local, name, data]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12); end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, central, name, end]);
}

test('files: a PDF with the rail XML attached, a Word notice, and images when OCR is not installed', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  await doc.attach(Buffer.from(railXml()), 'rai_issuer_20260919_1.xml', { mimeType: 'application/xml' });
  const [train] = await parseItineraryFile('火车票.pdf', Buffer.from(await doc.save()));
  assert.deepEqual([train.type, train.number, train.from, train.to], ['train', 'G252', '长沙', '上海']);

  assert.equal(docxText(docx(['上海科技大学与芒果 TV 技术交流日程安排', '9:00 报到'])), '上海科技大学与芒果 TV 技术交流日程安排\n9:00 报到');
  assert.deepEqual(await parseItineraryFile('日程.docx', docx(['技术交流日程安排'], false)), [{ type: 'document', file: '日程.docx', title: '技术交流日程安排', excerpt: '技术交流日程安排' }]);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-none-'));
  const before = process.env.OA_OCR_MODEL_DIR;
  process.env.OA_OCR_MODEL_DIR = empty;
  try {
    const { PNG } = require('pngjs');
    const png = PNG.sync.write(Object.assign(new PNG({ width: 4, height: 4 }), {}));
    const [image] = await parseItineraryFile('水单.png', png);
    assert.equal(image.type, 'unknown');
    assert.match(image.reason, /OCR 不可用.*缺少模型文件/);
  } finally {
    if (before === undefined) delete process.env.OA_OCR_MODEL_DIR; else process.env.OA_OCR_MODEL_DIR = before;
    fs.rmSync(empty, { recursive: true, force: true });
  }
  assert.equal((await parseItineraryFile('readme.txt', Buffer.from('hello')))[0].type, 'unknown');
});

test('发票 reads a 铁路电子客票 whose page has no text from its embedded XML: number, 票价, 国铁集团, 开票日期', async () => {
  const { inspectInvoice } = require('../dist/application/job-service.js');
  const doc = await PDFDocument.create();
  doc.addPage();
  await doc.attach(Buffer.from(railXml({ fare: '1005.00' })), 'rai_issuer_20260919_1.xml', { mimeType: 'application/xml' });
  const { invoice } = await inspectInvoice({ name: '火车票.pdf', base64: Buffer.from(await doc.save()).toString('base64') });
  assert.deepEqual([invoice.number, invoice.amount, invoice.seller, invoice.date],
    ['26429165818000000001', '1005.00', '中国国家铁路集团有限公司', '2026-09-19']);
  // A PDF with neither text nor a ticket XML is still refused.
  const blank = await PDFDocument.create();
  blank.addPage();
  await assert.rejects(inspectInvoice({ name: 'x.pdf', base64: Buffer.from(await blank.save()).toString('base64') }), /无法从 PDF 内容唯一识别/);
});

test('发票 reads a 铁路电子客票 whose text keeps only digits and Latin letters: the number from the text, 票价, 国铁集团 and date from the XML', async () => {
  const { inspectInvoice } = require('../dist/application/job-service.js');
  const { StandardFonts } = require('pdf-lib');
  // As 26319166100008853198.pdf (2026-07): “:26319166100008853198”, “:1058.00”, no 票价, no Chinese at all.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage();
  [':26429165818000000001', 'Shanghaihongqiao', 'G24', ':1058.00', ':123100000550588599', ':20260707'].forEach((line, index) =>
    page.drawText(line, { x: 40, y: 760 - index * 20, size: 12, font }));
  await doc.attach(Buffer.from(railXml({ fare: '1058.00' })), 'rai_issuer_20260707_1.xml', { mimeType: 'application/xml' });
  const { invoice } = await inspectInvoice({ name: '火车票.pdf', base64: Buffer.from(await doc.save()).toString('base64') });
  assert.deepEqual([invoice.number, invoice.amount, invoice.seller, invoice.date],
    ['26429165818000000001', '1058.00', '中国国家铁路集团有限公司', '2026-09-19']);
  // Another ticket's XML is not taken for this one.
  const other = await PDFDocument.create();
  const otherPage = other.addPage();
  otherPage.drawText(':26429165818000000009', { x: 40, y: 760, size: 12, font: await other.embedFont(StandardFonts.Helvetica) });
  await other.attach(Buffer.from(railXml({ fare: '1058.00' })), 'rai_issuer_20260707_1.xml', { mimeType: 'application/xml' });
  const read = (await inspectInvoice({ name: 'x.pdf', base64: Buffer.from(await other.save()).toString('base64') })).invoice;
  assert.equal(read.number, '26429165818000000009');
  assert.equal(read.amount, undefined);
});

// ---- 携程 机票出行单 (Flight Itinerary), shaped like the 2026-08 sample: Chinese half, then the same in English ----

const itineraryText = ({ order = '1990000000000001', total = '0.00', rebooked = true, flights = [['MU5618', '太平机场-哈尔滨/2026年8月23日19:25 /T2', '虹桥机场-上海/2026年8月23日22:45 /T2']] } = {}) =>
  ['', '总额', `¥${total}`, '改签手续费', '¥0.00', '状态', 'Confirmed',
    ...flights.flatMap(([number, out, back]) => ['航班号', number, '日期', '2026年8月23日19:25', '到达信息', back, '出发信息', out]),
    '机票出行单', '预订信息', `订单号：${order}.${rebooked ? ' 改签日期： 2026年8月21日' : ''}`, 'ZHANG/SAN  E12********00', '航班信息',
    'Total', `CNY ${total}`, 'Flight number', 'MU9999', 'Arrival info', 'Somewhere-Elsewhere/22:45, Aug 23, 2026', 'Flight Itinerary', 'Booking details',
    `Booking No.: ${order}.`].join('\n');

test('a 机票出行单 gives its flights from the Chinese half: cities, airports, times, order; a rebooked one says so', () => {
  assert.deepEqual(flightItineraryFromText(itineraryText(), 'mu.pdf'), [{ type: 'flight', file: 'mu.pdf', order: '1990000000000001', number: 'MU5618',
    date: '2026-08-23', time: '19:25', arriveDate: '2026-08-23', arriveTime: '22:45', from: '哈尔滨', to: '上海', fromCode: '太平机场', toCode: '虹桥机场',
    total: '0.00', rebooked: true }]);
  const plain = flightItineraryFromText(itineraryText({ total: '1,180.00', rebooked: false }), 'x')[0];
  assert.equal(plain.total, '1180.00');
  assert.equal(plain.rebooked, undefined);
  // Two flights (a connection): in time order, the order's amount once.
  const two = flightItineraryFromText(itineraryText({ rebooked: false, total: '900.00', flights: [
    ['MU2000', '虹桥机场-上海/2026年8月25日12:00 /T2', '天河机场-武汉/2026年8月25日14:00 /T3'],
    ['MU1000', '太平机场-哈尔滨/2026年8月25日07:00 /T2', '虹桥机场-上海/2026年8月25日10:00 /T2']] }), 'x');
  assert.deepEqual(two.map(item => [item.number, item.date, item.time]), [['MU1000', '2026-08-25', '07:00'], ['MU2000', '2026-08-25', '12:00']]);
  assert.deepEqual(two.map(item => item.total), ['900.00', ''], 'the amount on the first flight in time');
  assert.equal(flightItineraryFromText('订单号：1990000000000001 出发信息', 'x'), undefined, 'not a 机票出行单');
  assert.equal(flightItineraryFromText(itineraryText({ flights: [['MU5618', '太平机场-哈尔滨/2026年13月23日19:25', '虹桥机场-上海/2026年8月23日22:45']] }), 'x'), undefined);
});

test('a rebooked 出行单 alone: 交通费 left for the order’s 携程借款单, 改签 cost on 其他; with the order page, ticket and 改签 cost apart', () => {
  const rebooked = flightItineraryFromText(itineraryText({ total: '50.00' }), 'mu.pdf');
  const alone = buildItinerary(rebooked);
  const [leg] = alone.groups[0].legs;
  assert.deepEqual([leg.startDate, leg.startAddress, leg.arriveAddress, leg.vehicle, leg.trafficExpense, leg.fareOrder],
    ['2026-08-23', '哈尔滨', '上海', 'aircraft', '', '1990000000000001']);
  assert.match(leg.source, /MU5618 太平机场→虹桥机场 19:25，携程订单 1990000000000001（改签）/);
  assert.deepEqual(alone.ctripOrders, ['1990000000000001'], 'its 携程借款单 is still picked by order');
  assert.deepEqual([leg.otherAmount, leg.changeFee], ['', '50.00'], 'the 改签 cost is kept for the page, on 其他 only once its loan is found');
  assert.ok(alone.warnings.some(text => /已改签：出行单不含机票款，改签费用 50\.00 元在冲借款中找到该订单后计入“其他”；交通费按该订单携程借款单填入/.test(text)));
  assert.ok(!alone.warnings.some(text => /机场代码/.test(text)), 'airport names are not codes');

  // The order page of the original flight: replaced by the 出行单's flight, its total paid plus the 改签 cost.
  const original = flightFromRows(flightRows({ order: '1990000000000001', booked: '2026 8 1 10:00:00', out: '8 20 19:25 HRB T2', back: '8 20 22:45 SHA T2',
    number: 'MU5000' }), 'order.pdf');
  const merged = buildItinerary([original, ...rebooked]);
  assert.equal(merged.groups[0].legs.length, 1);
  assert.deepEqual([merged.groups[0].legs[0].startDate, merged.groups[0].legs[0].trafficExpense, merged.groups[0].legs[0].otherAmount, merged.groups[0].legs[0].fareOrder],
    ['2026-08-23', original.total, '', undefined]);
  assert.ok(merged.warnings.some(text => /交通费按原订单 .* 元，改签费用 50\.00 元在冲借款中找到该订单后计入“其他”；选择经费后均以携程借款单为准/.test(text)));

  // A 出行单 that was not rebooked is an ordinary flight; sanitizeItems keeps the flag.
  assert.equal(buildItinerary(flightItineraryFromText(itineraryText({ total: '1180.00', rebooked: false }), 'x')).groups[0].legs[0].trafficExpense, '1180.00');
  assert.equal(sanitizeItems(rebooked)[0].rebooked, true);
});

// ---- 携程商旅: 订单确认单, Order Information, and a PDF of several documents ----

const confirmation = ({ order = '1990000000000002', amount = '803.00', trips = [['上海 - 北京', '2026年10月31日14:00', 'MU5113', '14:00 (当地时间) 虹桥机场 T2', '16:15 (当地时间) 首都机场 T2']] } = {}) =>
  [' 订单确认单', '尊敬的客户，', '行程', ` 订单号   ${order} 订单金额： ¥${amount}(商旅公司账户)`,
    ...trips.flatMap(([route, date, number, out, back], index) => [`旅程 ${index + 1} ${route}`, `日期 ${date} 航班号 ${number} - 东方航空`,
      '飞行时长 2h 15min 舱位 经济舱', `起飞时间 ${out}`, `到达时间 ${back}`]), '乘机人 票号 常旅客卡号'].join('\n');
const information = ({ order = '1990000000000002', amount = '803.00' } = {}) =>
  ['Order Information', 'To: 上海科技大学 某旅行社', `订单号：${order} 代订人信息：`, '1、票面价 ¥600.00 1 ¥600.00', `支付方式： 商旅公司账户 ¥${amount}  金额总计：¥${amount}`].join('\n');
/** A 出行单 page of its own (it starts with 机票出行单), then its English copy as the next page. */
const itineraryPages = options => {
  const text = itineraryText(options);
  const at = text.indexOf('机票出行单');
  return [text.slice(at, text.indexOf('Total')) + '\n' + text.slice(0, at), `Flight Itinerary\nBooking details\nBooking No.: ${options?.order ?? '1990000000000001'}.`];
};

test('a 商旅 订单确认单 gives each 旅程: route, date, times, airports, the 订单金额 on the first; landing after midnight is the next day', () => {
  assert.deepEqual(flightConfirmationFromText(confirmation(), 'c.pdf'), [{ type: 'flight', file: 'c.pdf', order: '1990000000000002', number: 'MU5113',
    date: '2026-10-31', time: '14:00', arriveDate: '2026-10-31', arriveTime: '16:15', from: '上海', to: '北京', fromCode: '虹桥机场', toCode: '首都机场', total: '803.00' }]);
  const late = flightConfirmationFromText(confirmation({ trips: [['北京 - 上海', '2026年11月1日23:00', 'MU5130', '23:00 (当地时间) 首都机场 T2', '01:10 (当地时间) 虹桥机场 T2']] }), 'x')[0];
  assert.deepEqual([late.arriveDate, late.arriveTime], ['2026-11-02', '01:10']);
  assert.equal(flightConfirmationFromText('订单号 1990000000000002', 'x'), undefined);
});

test('a PDF of several 携程 documents: each read on its own, copies dropped, one order’s amount from the order itself', () => {
  const pages = [
    ...itineraryPages(), ...itineraryPages(),                                   // the same rebooked 出行单 twice
    information(), confirmation(), '退改签说明 上海-北京\n2026-10-17 14:00前 免费',     // an order with no 出行单: its own flight and amount
    ...itineraryPages({ order: '1990000000000003', total: '930.00', rebooked: false, flights: [['MU5116', '首都机场-北京/2026年11月1日15:00 /T2', '虹桥机场-上海/2026年11月1日17:15 /T2']] }),
    confirmation({ order: '1990000000000003', amount: '953.00', trips: [['北京 - 上海', '2026年11月1日15:00', 'MU5116', '15:00 (当地时间) 首都机场 T2', '17:15 (当地时间) 虹桥机场 T2']] }),
    information({ order: '1990000000000003', amount: '953.00' }),
  ];
  const flights = ctripTravelDocuments(pages, 'all.pdf');
  assert.deepEqual(flights.map(item => [item.order, item.number, item.date, item.from, item.to, item.total, Boolean(item.rebooked)]), [
    ['1990000000000001', 'MU5618', '2026-08-23', '哈尔滨', '上海', '0.00', true],
    ['1990000000000002', 'MU5113', '2026-10-31', '上海', '北京', '803.00', false],
    // The 出行单's flight, with the 订单金额 (953, service fee included) instead of its 总额 930.
    ['1990000000000003', 'MU5116', '2026-11-01', '北京', '上海', '953.00', false]]);
  assert.equal(flights[2].fromCode, '首都机场');
  // An Order Information page alone gives the amount when the 订单确认单 is missing.
  const noConfirmation = ctripTravelDocuments([...itineraryPages({ order: '1990000000000004', total: '930.00', rebooked: false }), information({ order: '1990000000000004', amount: '953.00' })], 'x');
  assert.equal(noConfirmation[0].total, '953.00');
  assert.equal(ctripTravelDocuments(['某酒店 水单', 'Flight Itinerary\nBooking No.: 1990000000000001.'], 'x'), undefined, 'no Chinese document: not this reader');
});

test('a 出行单 whose 航班号 stands on its own line, with a 实际承运 flight, gives the ticketed flight only', () => {
  const text = ['机票出行单', '订单号： 1990000000000005. 预订日期： 2025年10月11日', '出发信息 羽田机场-东京/2025年10月23日18:35 /T2',
    '到达信息 浦东机场-上海/2025年10月23日20:40 /T2', 'HO3138', '日期 2025年10月23日18:35 航班号', '实际承运：全日空航空 NH971', '总额 ¥4,212.00'].join('\n');
  const [flight] = flightItineraryFromText(text, 'x');
  assert.deepEqual([flight.number, flight.from, flight.to, flight.total], ['HO3138', '东京', '上海', '4212.00']);
});

// ---- 携程商旅 Order Information on its own: a PDF page, or a screenshot as PaddleOCR reads it ----

/** As OCR read a 2026-10 screenshot (passenger and numbers made up): a full-width colon, the minutes wrapped, 金额总计 misread. */
const OCR_ORDER_INFORMATION = ['Order Information ②携程商旅', 'To: 上海科技大学', '订单号：1990000000000006', '预订日期：2026年10月14日 出差原因 结算专用章',
  '乘机人信息', '张三 成人 781-0000000000', '描述 单价 数量 总价', '1、票面价 ￥2,750.00 1 ￥2,750.00', '起飞城市 到达城市 起飞时间 到达时间 航班号 舱位',
  '上海 大理 2026年10月20日13： 2026年10月20日16:', '00 50 MU9732 Y经济舱', '2、燃油 ¥90.00 1 ¥90.00', '3、民航基金 ￥50.00 1 ￥50.00',
  '4、普通服务费 ￥23.00 1 ￥23.00', '支付方式：商旅公司账户￥2,913.00 金额总计：￥2.913.00', '出票时间：2026年10月14日'].join('\n');

test('an Order Information screenshot gives its flight and the amount that equals its fee lines', () => {
  const found = orderInformationFromText(OCR_ORDER_INFORMATION, 'shot.png');
  assert.equal(found.amount, '2913.00', '2.913.00 misread, 2,913.00 stated, 2750 + 90 + 50 + 23 added up');
  assert.deepEqual(found.flights, [{ type: 'flight', file: 'shot.png', order: '1990000000000006', number: 'MU9732', date: '2026-10-20', time: '13:00',
    arriveDate: '2026-10-20', arriveTime: '16:50', from: '上海', to: '大理', fromCode: '上海', toCode: '大理', total: '2913.00', passenger: '张三' }]);
  // Through the reader of several documents too, and as a leg of its passenger.
  const [flight] = ctripTravelDocuments([OCR_ORDER_INFORMATION], 'shot.png');
  const trip = buildItinerary([flight]);
  assert.deepEqual([trip.groups[0].legs[0].startAddress, trip.groups[0].legs[0].arriveAddress, trip.groups[0].legs[0].trafficExpense], ['上海', '大理', '2913.00']);
  assert.deepEqual(trip.ctripOrders, ['1990000000000006']);
  assert.equal(trip.groups[0].passenger, '张三', 'the traveller is looked up in OA by this name');
  assert.deepEqual(sanitizeItems([flight])[0].passenger, '张三');
  // Two passengers, or a pinyin one: no name rather than a wrong one.
  assert.equal(orderInformationFromText(OCR_ORDER_INFORMATION.replace('张三 成人 781-0000000000', '张三 成人 781-0000000000\n李四 成人 781-0000000001'), 'x').flights[0].passenger, undefined);
  assert.equal(orderInformationFromText(OCR_ORDER_INFORMATION.replace('张三 成人', 'ZHANG/SAN 成人'), 'x').flights[0].passenger, undefined);
  // Amounts that disagree with the fee lines and with each other: no amount, rather than a guess.
  const unclear = orderInformationFromText(OCR_ORDER_INFORMATION.replace('账户￥2,913.00', '账户￥2,931.00').replace('2.913.00', '2,193.00'), 'x');
  assert.equal(unclear.amount, '');
  assert.equal(unclear.flights[0].total, '');
});

test('the PDF layout of Order Information: minutes on the line after the cities', () => {
  const text = ['Order Information', '订单号：1990000000000007 代订人信息：', '1、票面价 ¥600.00 1 ¥600.00', '起飞城市 到达城市 起飞时间 到达时间 航班号 舱位',
    '2026年10月31日14: 2026年10月31日16:', '上海 北京 MU5113 T 经济舱', '00 15', '2、 燃油 ¥90.00 1 ¥90.00', '3、 特价航班普通服务费 ¥23.00 1 ¥23.00',
    '支付方式： 商旅公司账户 ¥713.00  金额总计：¥713.00'].join('\n');
  const { flights, amount } = orderInformationFromText(text, 'x');
  assert.deepEqual([amount, flights[0].time, flights[0].arriveTime, flights[0].from, flights[0].to], ['713.00', '14:00', '16:15', '上海', '北京']);
});

test('a 出行单 flight takes its order’s passenger from the 订单确认单; flights without one go with a sole known traveller', () => {
  const named = confirmation({ order: '1990000000000003', amount: '953.00', trips: [['北京 - 上海', '2026年11月1日15:00', 'MU5116', '15:00 (当地时间) 首都机场 T2', '17:15 (当地时间) 虹桥机场 T2']] })
    + '\n李四 781-0000000002 MU000000000000';
  assert.equal(flightConfirmationFromText(named, 'x')[0].passenger, '李四');
  const flights = ctripTravelDocuments([...itineraryPages({ order: '1990000000000003', total: '930.00', rebooked: false,
    flights: [['MU5116', '首都机场-北京/2026年11月1日15:00 /T2', '虹桥机场-上海/2026年11月1日17:15 /T2']] }), named], 'x');
  assert.deepEqual(flights.map(item => [item.number, item.passenger, item.total]), [['MU5116', '李四', '953.00']]);
  // An unnamed flight joins the one traveller the other tickets name.
  const unnamed = flightItineraryFromText(itineraryText({ rebooked: false, total: '500.00' }), 'y');
  const trip = buildItinerary([...flights, ...unnamed]);
  assert.deepEqual(trip.groups.map(group => [group.passenger, group.legs.length]), [['李四', 2]]);
});

test('an Order Information screenshot whose OCR puts the logo first and the whole flight row on one line', () => {
  const text = ['②携程商旅 Order Information', 'To：上海科技大学 某旅行社', '订单号：1990000000000008', '乘机人信息', 'ZHANG/SAN 成人 781-0000000003',
    '描述 单价 数量 总价', '1、票面价 ￥600.00 1 ￥600.00', '起飞城市 到达城市 起飞时间 到达时间 航班号 舱位',
    '2026年10月31日14:2026年10月31日16: 上海 北京 MU5113 T经济舱 00 15', '2、燃油 ¥90.00 1 ¥90.00', '3、民航基金 ¥50.00 1 ￥50.00',
    '4、赠险服务费 ¥40.00 ¥40.00', '5、特价航班普通服务费 ￥23.00 ￥23.00', '支付方式：商旅公司账户￥803.00 金额总计：￥803.00'].join('\n');
  const [flight] = ctripTravelDocuments([text], 'shot.png');
  assert.deepEqual([flight.number, flight.date, flight.time, flight.arriveTime, flight.from, flight.to, flight.total, flight.passenger],
    ['MU5113', '2026-10-31', '14:00', '16:15', '上海', '北京', '803.00', undefined], 'a pinyin passenger is not looked up');
});

test('one 携程 order uploaded as several files gives its flight once, at the order’s amount, with its passenger', () => {
  const order = '1990000000000009';
  const flightPages = itineraryPages({ order, total: '819.00', rebooked: false, flights: [['MU5673', '浦东机场-上海/2026年8月15日20:15 /T1', '周水子机场-大连/2026年8月15日22:00']] });
  const bookingConfirmation = confirmation({ order, amount: '882.00', trips: [['上海 - 大连', '2026年8月15日20:15', 'MU5673', '20:15 (当地时间) 浦东机场 T1', '22:00 (当地时间) 周水子机场']] })
    + '\n李四 781-0000000004 MU000000000000';
  const files = {
    'BookingConfirmation.pdf': ctripTravelDocuments([bookingConfirmation], 'BookingConfirmation.pdf'),
    'Itinerary.pdf': ctripTravelDocuments(flightPages, 'Itinerary.pdf'),
    'All.pdf': ctripTravelDocuments([...flightPages, bookingConfirmation], 'All.pdf'),
  };
  assert.equal(files['Itinerary.pdf'][0].total, '819.00', 'a 出行单 alone: its 总额');
  assert.equal(files['All.pdf'][0].total, '882.00');
  const trip = buildItinerary(sanitizeItems(Object.values(files).flat()));
  assert.equal(trip.groups.length, 1);
  assert.deepEqual(trip.groups[0].legs.map(leg => [leg.startDate, leg.startAddress, leg.arriveAddress, leg.trafficExpense]), [['2026-08-15', '上海', '大连', '882.00']]);
  assert.equal(trip.groups[0].passenger, '李四');
  assert.match(trip.groups[0].legs[0].source, /浦东机场→周水子机场/, 'details from the copy naming airports');
  assert.deepEqual(trip.ctripOrders, [order]);
  assert.ok(trip.warnings.some(text => /3 份单据.*已合并为 1 段行程。出行单总额 819\.00 元与订单金额 882\.00 元不同/.test(text)));
  // Two files of one order, neither with the order's own amount: the first file's.
  const twice = buildItinerary([...ctripTravelDocuments(flightPages, 'a.pdf'), ...ctripTravelDocuments(flightPages, 'b.pdf')]);
  assert.deepEqual(twice.groups[0].legs.map(leg => leg.trafficExpense), ['819.00']);
  // Two different flights of one order stay two legs, the amount once.
  const roundTrip = ctripTravelDocuments(itineraryPages({ order, total: '1500.00', rebooked: false, flights: [
    ['MU5673', '浦东机场-上海/2026年8月15日20:15 /T1', '周水子机场-大连/2026年8月15日22:00'], ['MU5674', '周水子机场-大连/2026年8月18日09:00', '浦东机场-上海/2026年8月18日10:50 /T1']] }), 'r.pdf');
  const both = buildItinerary([...roundTrip, ...ctripTravelDocuments(itineraryPages({ order, total: '1500.00', rebooked: false, flights: [
    ['MU5673', '浦东机场-上海/2026年8月15日20:15 /T1', '周水子机场-大连/2026年8月15日22:00'], ['MU5674', '周水子机场-大连/2026年8月18日09:00', '浦东机场-上海/2026年8月18日10:50 /T1']] }), 'r2.pdf')]);
  assert.deepEqual(both.groups[0].legs.map(leg => [leg.startDate, leg.trafficExpense]), [['2026-08-15', '1500.00'], ['2026-08-18', '']]);
});

// ---- 携程 hotels paid by the school in advance: 订单确认单 and 订单详情 (made-up guests and numbers) ----

const HOTEL_CONFIRMATION = [' 订单确认单', '尊敬的客户，', '请查收您的行程确认单。 房费预付到携程，酒店不提供水单。', '行程',
  ' 订单号   1990000000000010 订单金额: ¥582.00 (公司支付)', '云龙 - 云上四季酒店(某某店)', '入住日期 2026年10月20日   13:00后 离店日期 2026年10月23日   12:00前',
  '房型 高级大床房 房间数量 1', '支付方式 公司支付', '餐食 含早餐', '入住人', '张三', '取消政策', '2026年10月20日18:00前可免费取消。'].join('\n');
/** As OCR reads a printed 订单详情 web page (2026-07 sample; names and numbers made up). */
const HOTEL_DETAIL = ['会议活动 B携程商旅 首页 某某 待我审批 简体中文', '我的携程/酒店订单/订单详情 吕打印订单', '订单号：1990000000000011间 长沙某某大酒店',
  '预订类型：因公预订 联系方式', '下单时间(酒店当地时间)：2026年7月17，周五，20:31', '已成交 公司支付 ￥469', '房费 1间，1晚，共￥578',
  '2026年7月18日无餐食 1×￥578', '优惠 1间，1晚。共-￥109', '入住日期 退房日期', '7月18日（周六）14:00后 1晚 7月19日（周日）12:00前',
  '7月19日（周日）06:00前', '入住人', '张三 李四', '报销凭证', '发票统一寄送给公司'].join('\n');

test('a 携程 hotel 订单确认单: order, hotel, dates, the one guest, paid in advance by the school', () => {
  assert.deepEqual(ctripHotelFromText(HOTEL_CONFIRMATION, 'h.pdf'), { type: 'hotel', file: 'h.pdf', guest: '张三', arrival: '2026-10-20', departure: '2026-10-23',
    nights: 3, amount: '582.00', order: '1990000000000010', hotelName: '云龙 - 云上四季酒店(某某店)', prepaid: true });
  const paidByGuest = ctripHotelFromText(HOTEL_CONFIRMATION.replace(/公司支付/g, '到店付').replace('房费预付到携程，', ''), 'x');
  assert.equal(paidByGuest.prepaid, undefined);
  assert.deepEqual(ctripTravelDocuments([HOTEL_CONFIRMATION], 'h.pdf').map(item => item.type), ['hotel'], 'not read as a flight confirmation');
});

test('a 携程 hotel 订单详情: no year on the dates (the 下单时间 one), the amount paid after discounts, two guests name none', () => {
  assert.deepEqual(ctripHotelDetailFromText(HOTEL_DETAIL, 'd.pdf'), { type: 'hotel', file: 'd.pdf', guest: '', arrival: '2026-07-18', departure: '2026-07-19',
    nights: 1, amount: '469.00', order: '1990000000000011', hotelName: '长沙某某大酒店', prepaid: true });
  // Over the new year: the departure is in the next one.
  const late = ctripHotelDetailFromText(HOTEL_DETAIL.replace('2026年7月17', '2026年12月30').replace('7月18日（周六）14:00后 1晚 7月19日（周日）', '12月31日（周四）14:00后 1晚 1月1日（周五）'), 'x');
  assert.deepEqual([late.arrival, late.departure, late.nights], ['2026-12-31', '2027-01-01', 1]);
  assert.equal(ctripHotelDetailFromText(HOTEL_DETAIL.replace('1晚 7月19日', '2晚 7月19日'), 'x'), undefined, 'N晚 must agree with the dates');
});

test('a prepaid 携程 hotel is 住宿费 of the trip and its 携程借款单 is picked by order; a folio of another stay still counts', () => {
  const train = trainFromXml(railXml({ from: '上海虹桥', to: '长沙南', date: '2026-07-18', time: '08:00' }), 't.pdf');
  const hotel = ctripHotelDetailFromText(HOTEL_DETAIL, 'd.pdf');
  const trip = buildItinerary(sanitizeItems([train, hotel, { ...hotel, file: 'again.pdf' }]));
  assert.equal(trip.groups[0].legs[0].hotelExpense, '469.00', 'the same order twice counts once');
  assert.deepEqual(trip.ctripOrders, ['1990000000000011']);
  assert.ok(trip.warnings.some(text => /携程酒店订单 1990000000000011（长沙某某大酒店） 2026-07-18 至 2026-07-19 1 晚，公司预付 469\.00 元，已计入住宿费/.test(text)));
  assert.ok(!trip.warnings.some(text => /住宿费暂按水单金额/.test(text)), 'no folio is asked for');
  // A hotel invoice of the same amount: flagged as a likely double count.
  const doubled = buildItinerary([train, hotel, { type: 'hotel_invoice', file: 'inv.pdf', amount: '469.00', seller: '某酒店', date: '2026-07-19' }]);
  assert.equal(doubled.groups[0].legs[0].hotelExpense, '938.00');
  assert.ok(doubled.warnings.some(text => /inv\.pdf.*金额与携程预付酒店订单相同/.test(text)));
  // Paid at the hotel: an ordinary stay, its loan not picked.
  const own = buildItinerary([train, { ...hotel, prepaid: undefined }]);
  assert.deepEqual(own.ctripOrders, []);
});

test('a PDF without text or pictures is drawn page by page for OCR (headless Chrome, no network)', async () => {
  const { renderPdfPages } = require('../dist/infrastructure/pdf-render.js');
  const doc = await PDFDocument.create();
  for (let i = 0; i < 2; i++) doc.addPage([300, 200]).drawRectangle({ x: 20, y: 20, width: 100, height: 50 });
  const pages = await renderPdfPages(Buffer.from(await doc.save()), 4, 2);
  assert.equal(pages.length, 2);
  for (const png of pages) {
    assert.deepEqual([...png.subarray(1, 4)].map(code => String.fromCharCode(code)).join(''), 'PNG');
    assert.equal(png.readUInt32BE(16), 600, 'width at scale 2');
  }
});

// ---- 携程商旅 改签 settlement: an Order Information with 差价 and 改签手续费 and no flight table ----

const CHANGE_SETTLEMENT = ['Order Information', 'To: 上海科技大学 某旅行社', '订单号：1990000000000012 代订人信息：', '改签日期： 2026年9月28日 出差原因：',
  '乘机人信息', '张三 成人 781-0000000005', '描述 单价 数量 总价', '1、 差价 ¥130.00 1 ¥130.00', '2、 改签手续费 ¥215.00 1 ¥215.00',
  '支付方式： 商旅公司账户 ¥345.00  金额总计：¥345.00'].join('\n');

test('a 改签 settlement alone: no leg, nothing on 其他, 无行程信息，无法匹配; never the order’s ticket amount', () => {
  const [item] = ctripTravelDocuments([CHANGE_SETTLEMENT], 'change.pdf');
  assert.deepEqual(item, { type: 'flight_other', file: 'change.pdf', order: '1990000000000012', total: '345.00', change: '改签' });
  assert.equal(sanitizeItems([item])[0].change, '改签');
  assert.equal(sanitizeItems([{ ...item, change: '其他' }]), undefined);
  // With a train leg of another trip: still not on 其他; shown to the page for its loan, which is not picked.
  const train = trainFromXml(railXml({ from: '上海虹桥', to: '北京南', date: '2026-09-29', time: '08:00' }), 't.pdf');
  const trip = buildItinerary([train, item]);
  assert.equal(trip.groups[0].legs[0].otherAmount, '');
  assert.deepEqual(trip.ctripOrders, []);
  assert.deepEqual(trip.ctripChanges, [{ order: '1990000000000012', total: '345.00', file: 'change.pdf', change: '改签' }]);
  assert.ok(trip.warnings.some(text => /携程订单 1990000000000012的改签结算单：差价、改签手续费 345\.00 元）：没有该订单的航班信息，改签费用 345\.00 元，选择经费、在冲借款中找到该订单后计入“其他”/.test(text)));
  // A 退票 settlement: listed for the page, which puts its fee on 其他 of a leg (the first by default); the server places none.
  const refund = buildItinerary([train, { ...item, change: '退票', total: '120.00' }]);
  assert.equal(refund.groups[0].legs[0].otherAmount, '');
  assert.deepEqual(refund.ctripDocuments, [{ order: '1990000000000012', kind: 'change', amount: '120.00', hasLeg: false, change: '退票', files: ['change.pdf'] }]);
  assert.ok(refund.warnings.some(text => /没有该订单的航班信息，退票费 120\.00 元，选择经费、在冲借款中找到该订单后计入“其他”/.test(text)));
  // Without any leg: the warning says a leg is needed.
  assert.ok(buildItinerary([{ ...item, change: '退票', total: '120.00' }]).warnings.some(text => /退票费 120\.00 元，需要一段行程才能计入/.test(text)));
});

test('a 改签 settlement of an order with its flight goes on 其他 of that order’s leg; with the rebooked 出行单, once', () => {
  const item = ctripTravelDocuments([CHANGE_SETTLEMENT], 'change.pdf')[0];
  const original = flightFromRows(flightRows({ order: '1990000000000012', booked: '2026 9 1 10:00:00', out: '9 29 08:00 PVG T2', back: '9 29 10:10 PEK T3' }), 'order.pdf');
  const withTicket = buildItinerary([original, item]);
  assert.deepEqual([withTicket.groups[0].legs[0].trafficExpense, withTicket.groups[0].legs[0].otherAmount, withTicket.groups[0].legs[0].changeFee], [original.total, '', '345.00'],
    'on 其他 only once the order’s loan is found');
  assert.deepEqual(withTicket.ctripChanges, [], 'the order’s loan is picked with its flight');
  assert.deepEqual(withTicket.ctripDocuments.map(item => [item.ticket, item.changeFee, item.amount]), [[original.total, '345.00', (Number(original.total) + 345).toFixed(2)]]);
  assert.ok(withTicket.warnings.some(text => /：选择经费、在冲借款中找到该订单后，费用计入该订单航段的“其他”；行程仍是改签前的航班，请上传改签后的机票出行单/.test(text)));
  // The rebooked 出行单 of the order (its 总额 0.00 as printed): the settlement's 345 is the 改签 cost, not also on 其他.
  const rebooked = flightItineraryFromText(itineraryText({ order: '1990000000000012', total: '0.00' }), 'itinerary.pdf');
  const merged = buildItinerary([original, ...rebooked, item]);
  assert.equal(merged.groups[0].legs.length, 1);
  assert.deepEqual([merged.groups[0].legs[0].trafficExpense, merged.groups[0].legs[0].otherAmount, merged.groups[0].legs[0].changeFee], [original.total, '', '345.00'], 'the settlement’s 345 once, for the page');
  assert.ok(merged.warnings.some(text => /交通费按原订单 .* 元，改签费用 345\.00 元在冲借款中找到该订单后计入“其他”/.test(text)));
  // In one PDF with the order's 出行单: the settlement does not become the order's amount.
  const bundle = ctripTravelDocuments([...itineraryPages({ order: '1990000000000012', total: '930.00', rebooked: false }), CHANGE_SETTLEMENT], 'all.pdf');
  assert.deepEqual(bundle.map(entry => [entry.type, entry.total]), [['flight', '930.00'], ['flight_other', '345.00']]);
});

test('ctripDocuments: each 携程 order of the 票据 with its amount, leg and kind, for the page to compare with the loans', () => {
  const flight = flightFromRows(flightRows({ order: '1990000000000019' }), 'a.pdf');
  const rebooked = flightItineraryFromText(itineraryText({ order: '1990000000000020', total: '0.00' }), 'b.pdf');
  const hotel = { type: 'hotel', file: 'h.pdf', guest: '', arrival: '2026-04-07', departure: '2026-04-08', nights: 1, amount: '469.00', order: '1990000000000021', prepaid: true };
  const change = { type: 'flight_other', file: 'c.pdf', order: '1990000000000022', total: '345.00', change: '改签' };
  const trip = buildItinerary([flight, ...rebooked, hotel, change]);
  assert.deepEqual(trip.ctripDocuments.map(item => [item.order, item.kind, item.amount, item.hasLeg, Boolean(item.rebooked)]), [
    ['1990000000000019', 'flight', flight.total, true, false], ['1990000000000020', 'flight', '', true, true],
    ['1990000000000021', 'hotel', '469.00', true, false], ['1990000000000022', 'change', '345.00', false, false]]);
  const legs = trip.groups.flatMap(group => group.legs);
  assert.deepEqual(legs.map(leg => leg.order), ['1990000000000019', '1990000000000020'], 'flight legs carry their order');
});

test('one 携程 order number, one order: copies whose 航班号 differ (an OCR slip) are one leg, and the order is listed once', () => {
  const order = '1990000000000027';
  const page = flightFromRows(flightRows({ order, booked: '2026 10 1 10:00:00', out: '10 20 13:00 PVG T2', back: '10 20 16:50 DLU', number: 'MU9732' }), 'order.pdf');
  const shot = { ...page, file: 'shot.png', number: 'MU9782', fromCode: '上海', toCode: '大理', passenger: '张三' };
  const settlement = { type: 'flight_other', file: 'change.pdf', order, total: '345.00', change: '退票' };
  const trip = buildItinerary([page, shot, settlement]);
  assert.equal(trip.groups.flatMap(group => group.legs).length, 1);
  assert.equal(trip.groups[0].passenger, '张三', 'the passenger from any copy');
  assert.deepEqual(trip.ctripDocuments.map(item => [item.order, item.kind]), [[order, 'flight']], 'listed once, as the flight order');
  assert.deepEqual(trip.ctripOrders, [order]);
  assert.ok(trip.warnings.some(text => /携程订单 1990000000000027 的 2 份单据（order\.pdf、shot\.png）已合并为 1 段行程/.test(text)));
});

test('a refunded 携程 order page (paid ¥912, ¥849 back): a 退票 of 63, on 其他 of the first leg, never a 912 fee', () => {
  // Its text layer as read (no Chinese glyphs), order made up.
  const rows = ['&', '/ /', '- :1990000000000030 ¥912', '¥849', '[ ]', '2026 6 5 17:43:38', '¥849x1', '2.8 ¥649x1', '¥50x1', '¥150x1', '¥40x1', '¥23x1',
    '&', '2026 6 7 13:09:00', '¥849', '6 7  -  20:10-22:20 2h10m', 'Copyright©1999-2026,ctrip.com.all rightsreserved.'];
  const refund = flightFromRows(rows, 'refund.pdf');
  assert.deepEqual(refund, { type: 'flight_other', file: 'refund.pdf', order: '1990000000000030', total: '63.00', change: '退票' });
  const trip = buildItinerary([flightFromRows(flightRows(), 'out.pdf'), refund]);
  assert.deepEqual(trip.ctripDocuments.find(entry => entry.kind === 'change'), { order: '1990000000000030', kind: 'change', amount: '63.00', hasLeg: false, change: '退票', files: ['refund.pdf'] });
  // An ordinary order page is unchanged: its order line has no amount.
  assert.equal(flightFromRows(flightRows(), 'x').type, 'flight');
});

test('tickets naming nobody (携程 order pages): the one Chinese-named guest of the folios is the traveller; otherwise none is guessed', () => {
  const flight = flightFromRows(flightRows(), 'out.pdf');
  const folio = { type: 'hotel', file: 'f.pdf', guest: '张三', arrival: '2026-04-07', departure: '2026-04-08', nights: 1, amount: '416.00' };
  const named = buildItinerary([flight, folio]);
  assert.equal(named.groups[0].passenger, '张三');
  assert.ok(named.warnings.some(text => /车票、机票上读不出出差人姓名，出差人按住宿单据的入住人“张三”填写，请核对。/.test(text)));
  // A pinyin guest, two guests, or a rail passenger already named: no guess from the folio.
  assert.equal(buildItinerary([flight, { ...folio, guest: 'Yi Teacher' }]).groups[0].passenger, null);
  assert.equal(buildItinerary([flight, folio, { ...folio, file: 'g.pdf', guest: '李四' }]).groups[0].passenger, null);
  const rail = trainFromXml(railXml({ from: '长沙南', to: '上海虹桥', date: '2026-04-08' }), 't.pdf');
  assert.deepEqual(buildItinerary([flight, rail, { ...folio, guest: '李四' }]).groups.map(group => group.passenger), [rail.passenger]);
});

test('携程 订单详情 passenger: the one name under 出行信息, as OCR reads it (张三成人) or spaced; two names or none give none', () => {
  const { onePassenger } = require('../dist/domain/itinerary.js');
  assert.equal(onePassenger('保险\n出行信息\n教师乙成人\n身份证4408****\n票号：781-2167775663\n联系方式'), '教师乙');
  assert.equal(onePassenger('出行信息\n欧阳明 成人\n身份证'), '欧阳明');
  assert.equal(onePassenger('出行信息\n教师乙成人\n王五 成人\n'), undefined);
  assert.equal(onePassenger('联系方式\n教师乙成人'), undefined);
});

test('a screenshot of a rebooked 机票出行单: OCR puts the 携程商旅 logo before the title, it is still read as the 出行单', () => {
  const text = ['口携程商旅 机票出行单', '预订信息', '订单号：1990000000000019.改签日期：2026年8月21日', 'TEACHER/BINGUSA31*****00',
    '票号 781-3900000000 出票航司 东方航空', '航班信息', '哈尔滨-上海', '出发信息 太平机场-哈尔滨/2026年8月23日19:25/T2',
    '到达信息 虹桥机场-上海/2026年8月23日22:45/T2', '日期 2026年8月23日19:25 航班号 MU5618', '舱位 经济舱 状态 Confirmed',
    '费用明细', '差价 ￥0.00 改签手续费 ￥0.00', '燃油差 ￥0.00', '总额 ￥0.00'].join('\n');
  const items = ctripTravelDocuments([text], 'shot.png');
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].type, items[0].order, items[0].number, items[0].date, items[0].from, items[0].to, items[0].rebooked],
    ['flight', '1990000000000019', 'MU5618', '2026-08-23', '哈尔滨', '上海', true]);
});

test('several trips on one form: days per trip (a new one at each departure from home), a same-day repeat said, not counted twice', () => {
  const t = (number, date, from, to, fare) => trainFromXml(railXml({ from, to, date, train: number, fare, time: '08:00' }), `${number}.pdf`);
  // As the 2026-10 上海↔合肥 form: one-way 10-09, 10-17 (two tickets) to 10-18, one-way 10-24, 11-04 to 11-05.
  const result = buildItinerary([t('G1', '2026-10-09', '上海虹桥', '合肥南', '852.00'), t('G2', '2026-10-17', '上海虹桥', '合肥南', '399.00'),
    t('G3', '2026-10-17', '上海虹桥', '合肥南', '395.50'), t('G4', '2026-10-18', '合肥南', '上海虹桥', '655.00'),
    t('G5', '2026-10-24', '上海虹桥', '合肥南', '795.00'), t('G6', '2026-11-04', '上海虹桥', '合肥南', '628.00'),
    t('G7', '2026-11-05', '合肥南', '上海虹桥', '716.00')]);
  assert.deepEqual(result.groups[0].legs.map(leg => leg.travelDays), [1, 2, 0, 0, 1, 2, 0], 'not 28 days on the first leg');
  const text = result.warnings.join('\n');
  assert.match(text, /2026-10-17 上海→合肥 有两张车票（G2 399\.00 元、G3 395\.50 元）。如果是改签或重复购票，请删除没有乘坐的那一段/);
  assert.match(text, /本单包含 4 次出差（2026-10-09 1 天、2026-10-17 至 2026-10-18 2 天、2026-10-24 1 天、2026-11-04 至 2026-11-05 2 天）/);
  // The repeat is not a missing leg; the one-way trips still are.
  assert.equal(result.warnings.filter(w => /中间缺少一段行程/.test(w)).length, 2);
  assert.ok(!/像是两次出差/.test(text));
  // One round trip stays one trip, its days on the first leg.
  const one = buildItinerary([t('G1', '2026-10-17', '上海虹桥', '合肥南', '399.00'), t('G4', '2026-10-19', '合肥南', '上海虹桥', '655.00')]);
  assert.deepEqual(one.groups[0].legs.map(leg => leg.travelDays), [3, 0]);
  assert.ok(!one.warnings.some(w => /次出差/.test(w)));
});

test('trips: the page’s copy (public/js/trips.js) and the server’s (domain/trips.ts) count the same; a day is counted once', async () => {
  const fs = require('node:fs'), path = require('node:path');
  const page = await import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'trips.js')).toString('base64')}`);
  const server = require('../dist/domain/trips.js');
  const cases = {
    'one round trip': [['2026-10-17', '2026-10-17', '上海', '合肥'], ['2026-10-19', '2026-10-19', '合肥', '上海']],
    'four trips, a same-day repeat': [['2026-10-09', '2026-10-09', '上海', '合肥'], ['2026-10-17', '2026-10-17', '上海', '合肥'],
      ['2026-10-17', '2026-10-17', '上海', '合肥'], ['2026-10-18', '2026-10-18', '合肥', '上海'], ['2026-10-24', '2026-10-24', '上海', '合肥'],
      ['2026-11-04', '2026-11-04', '上海', '合肥'], ['2026-11-05', '2026-11-05', '合肥', '上海']],
    'two trips the same day': [['2026-10-17', '2026-10-17', '上海', '合肥'], ['2026-10-17', '2026-10-17', '合肥', '上海'],
      ['2026-10-17', '2026-10-17', '上海', '南京'], ['2026-10-17', '2026-10-17', '南京', '上海']],
    'back and off again the next day, sharing it': [['2026-10-17', '2026-10-17', '上海', '合肥'], ['2026-10-18', '2026-10-18', '合肥', '上海'],
      ['2026-10-18', '2026-10-18', '上海', '南京'], ['2026-10-19', '2026-10-19', '南京', '上海']],
    'overnight arrival': [['2026-10-17', '2026-10-18', '上海', '乌鲁木齐'], ['2026-10-20', '2026-10-20', '乌鲁木齐', '上海']],
  };
  const expected = { 'one round trip': [3], 'four trips, a same-day repeat': [1, 2, 1, 2], 'two trips the same day': [1, 0],
    'back and off again the next day, sharing it': [2, 1], 'overnight arrival': [4] };
  for (const [name, rows] of Object.entries(cases)) {
    const s = server.splitTrips(rows.map(([start, end, from, to]) => ({ start, end, from, to })));
    const p = page.splitTrips(rows.map(([startDate, arriveDate, startAddress, arriveAddress]) => ({ startDate, arriveDate, startAddress, arriveAddress })));
    assert.deepEqual(s.map(trip => trip.counted), expected[name], `server: ${name}`);
    assert.deepEqual(p.map(trip => [trip.from, trip.to, trip.days, trip.counted]), s.map(trip => [trip.from, trip.to, trip.days, trip.counted]), `page = server: ${name}`);
  }
  // The legs filled from tickets: two trips the same day, 1 day on the first, 0 on the second.
  const t = (number, from, to) => trainFromXml(railXml({ from, to, date: '2026-10-17', train: number, time: '08:00' }), `${number}.pdf`);
  const legs = buildItinerary([t('G1', '上海虹桥', '合肥南'), t('G2', '合肥南', '上海虹桥'), t('G3', '上海虹桥', '南京南'), t('G4', '南京南', '上海虹桥')]);
  assert.deepEqual(legs.groups[0].legs.map(leg => leg.travelDays), [1, 0, 0, 0]);
  assert.match(legs.warnings.join('\n'), /本单包含 2 次出差.*0 天（与前一次出差同日，不重复计）.*同一天只算一天，共 1 天/);
});

test('lodging nights: a 水单 and the 携程酒店订单 of one stay are one night, not two; separate stays add up', () => {
  const t = (number, date, from, to) => trainFromXml(railXml({ from, to, date, train: number, time: '08:00' }), `${number}.pdf`);
  const stay = (file, arrival, departure, amount, extra = {}) => ({ type: 'hotel', file, guest: '', arrival, departure,
    nights: Math.round((Date.parse(departure) - Date.parse(arrival)) / 86400000), amount, ...extra });
  const trip = [t('G1', '2026-07-05', '上海虹桥', '北京南'), t('G2', '2026-07-08', '北京南', '上海虹桥')];
  // As the 2026-07 北京 trip: the 携程 order (811, school paid) and its 水单 (0.00), both 07-05 → 07-06.
  const same = buildItinerary([...trip, stay('ctrip.pdf', '2026-07-05', '2026-07-06', '811.00', { order: '1990000000000023', prepaid: true }),
    stay('folio.pdf', '2026-07-05', '2026-07-06', '0.00')]);
  assert.equal(same.groups[0].legs[0].nights, 1);
  // Two different stays (07-05 → 07-06, 07-06 → 07-08): three nights.
  const two = buildItinerary([...trip, stay('a.pdf', '2026-07-05', '2026-07-06', '500.00'), stay('b.pdf', '2026-07-06', '2026-07-08', '900.00')]);
  assert.equal(two.groups[0].legs[0].nights, 3);
});
