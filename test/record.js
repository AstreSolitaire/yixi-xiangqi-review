'use strict';
/* 弈析 · 棋谱模块测试：文本解析、导出、JSON 往返、开局识别。运行：node test/record.js */
const path = require('path');
['util.js', 'board.js', 'notation.js', 'eval.js', 'search.js', 'record.js'].forEach(f => require(path.join(__dirname, '..', 'app', 'js', f)));
const XQ = globalThis.XQ;
const B = XQ.board, R = XQ.record, N = XQ.notation;

let passed = 0, failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}: ${e && e.message ? e.message : e}`);
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what || '值'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
}
function ok(cond, what) {
  if (!cond) throw new Error(what || '断言失败');
}

const CN = `[Event "测试赛"]
[Red "红方"]
[Black "黑方"]
[Result "*"]
 1. 炮二平五 马8进7
 2. 马二进三 车9平8
 3. 车一平二 马2进3
 4. 兵七进一 卒7进1
 5. 马八进七 象3进5
 6. 车二进六 炮8平9
 7. 车二平三 炮9退1
 8. 马七进六 炮9平7
 9. 车三平四 士4进5 红胜`;
const EXPECT = ['炮二平五', '马8进7', '马二进三', '车9平8', '车一平二', '马2进3', '兵七进一', '卒7进1', '马八进七', '象3进5', '车二进六', '炮8平9', '车二平三', '炮9退1', '马七进六', '炮9平7', '车三平四', '士4进5'];

console.log('[棋谱解析]');
test('标准中文棋谱', () => {
  const { game, warnings } = R.parseGameText(CN);
  eq(warnings.length, 0, '不应有警告');
  eq(game.moves.map(m => m.notation).join(' '), EXPECT.join(' '));
  eq(game.headers.red, '红方');
  eq(game.headers.event, '测试赛');
  eq(game.headers.result, '1-0', '正文结果');
  eq(game.length, 18);
});
test('无分隔符的连续记谱', () => {
  const { game, warnings } = R.parseGameText('炮二平五马8进7马二进三车9平8车一平二马2进3');
  eq(warnings.length, 0);
  eq(game.length, 6);
  eq(game.moves[5].notation, '马2进3');
});
test('天天象棋写法（红方阿拉伯数字）', () => {
  const text = '1. 炮2平5 马8进7\n2. 马2进3 车9平8\n3. 车1平2 马2进3\n4. 兵7进1 卒7进1\n5. 马8进7 象3进5';
  const { game, warnings } = R.parseGameText(text);
  eq(warnings.length, 0, warnings.join('；'));
  eq(game.moves.map(m => m.notation).join(' '), EXPECT.slice(0, 10).join(' '));
});
test('ICCS 坐标', () => {
  const text = '1. h2e2 h9g7 2. h0g2 i9h9 3. i0h0 b9c7 4. c3c4 g6g5 5. b0c2 c9e7';
  const { game, warnings } = R.parseGameText(text);
  eq(warnings.length, 0, warnings.join('；'));
  eq(game.moves.map(m => m.notation).join(' '), EXPECT.slice(0, 10).join(' '));
});
test('繁体、全角、中文方括号头信息、评注', () => {
  const text = '[紅方:"許銀川"]\n[黑方:"洪智"]\n[結果:"和棋"]\n1. 砲二平五 馬8進7 {屏風馬} 2. 馬二進三 車9平8 $1 3. 車一平二！';
  const { game, warnings } = R.parseGameText(text);
  eq(warnings.length, 0, warnings.join('；'));
  eq(game.headers.red, '許銀川');
  eq(game.headers.black, '洪智');
  eq(game.headers.result, '1/2-1/2');
  eq(game.length, 5);
  eq(game.moves[1].comment, '屏風馬');
  eq(game.moves[3].tag, '!', '$1 评注');
  eq(game.moves[4].tag, '!', '全角感叹号');
});
test('变例括号内容被忽略', () => {
  const text = '1. 炮二平五 (1. 相三进五 马2进3) 马8进7 2. 马二进三 (2. 车一平二) 车9平8';
  const { game, warnings } = R.parseGameText(text);
  eq(warnings.length, 0);
  eq(game.length, 4);
  eq(game.moves[3].notation, '车9平8');
});
test('无法识别的着法跳过并给出警告', () => {
  const { game, warnings } = R.parseGameText('1. 炮二平五 马8进7 2. 车九进十 马二进三 车9平8');
  ok(warnings.length >= 1, '应有警告');
  eq(game.length, 4, '跳过一处后继续');
  eq(game.moves[3].notation, '车9平8');
  ok(warnings[0].includes('车九进十'), '警告应指明是哪一着：' + warnings[0]);
  const junk = R.parseGameText('这里不是棋谱，只是一段说明文字。');
  ok(junk.empty, '纯文字应解析为空');
});
test('非标准起始局面（FEN）', () => {
  const fen = '3k5/9/9/9/9/9/9/9/9/4K4 w'; // 黑将在 (0,3)
  const { game, warnings } = R.parseGameText(`[FEN "4k4/9/9/9/9/9/9/9/9/3K5 w"]\n[FEN "bad"]`);
  ok(warnings.length >= 1, '无效 FEN 应告警');
  const good = R.parseGameText(`[FEN "${fen}"]\n1. 帅五平四 将4进1`).game;
  eq(good.startFen, fen);
  eq(good.moves.map(m => m.notation).join(' '), '帅五平四 将4进1');
});
test('空输入与空白', () => {
  ok(R.parseGameText('').empty);
  ok(R.parseGameText(null).empty);
  ok(R.parseGameText('   \n\n  ').empty);
});

console.log('[导出]');
test('文本往返：导出再读入得到同一盘棋', () => {
  for (const style of ['cn', 'arabic', 'iccs']) {
    const game = R.parseGameText(CN).game;
    const text = R.gameToText(game, style);
    const back = R.parseGameText(text);
    eq(back.warnings.length, 0, style + ' 不应有警告');
    eq(back.game.moves.map(m => m.notation).join(' '), EXPECT.join(' '), style);
    eq(back.game.headers.result, '1-0');
    ok(text.trimEnd().endsWith('红胜'), style + ' 正文应以中文结果收尾');
  }
});
test('导出格式', () => {
  const game = R.parseGameText(CN).game;
  const cn = R.gameToText(game, 'cn');
  ok(cn.includes('[Red "红方"]') && cn.includes('[Game "Chinese Chess"]'), '头信息');
  ok(/\n 1\. 炮二平五  马8进7\n 2\. 马二进三/.test(cn), '每回合一行');
  ok(/\n 9\. 车三平四  士4进5  红胜\n$/.test(cn), '结果');
  const arabic = R.gameToText(game, 'arabic');
  ok(arabic.includes('1. 炮2平5  马8进7'), '红方阿拉伯数字：' + arabic.split('\n').find(l => l.includes('1.')));
  const iccs = R.gameToText(game, 'iccs');
  ok(iccs.includes('1. h2e2  h9g7'), 'ICCS');
});
test('JSON 往返（含分析数据）', () => {
  const game = R.parseGameText(CN).game;
  game.analysis = { points: game.moves.map((m, i) => ({ depth: i })), stats: {} };
  game.analysis.points.push({ depth: 99 });
  const json = JSON.parse(JSON.stringify(R.gameToJSON(game)));
  const back = R.gameFromJSON(json);
  eq(back.moves.map(m => m.notation).join(' '), EXPECT.join(' '));
  eq(back.startFen, null);
  eq(back.analysis.points.length, 19, '分析数据保留');
  const bad = JSON.parse(JSON.stringify(R.gameToJSON(game)));
  bad.moves[3].to = 0;
  let threw = false;
  try { R.gameFromJSON(bad); } catch (e) { threw = true; }
  ok(threw, '损坏的 JSON 应报错');
});
test('评注与标签随文本保留', () => {
  const game = new R.Game();
  const p = game.position;
  game.play(N.parseMove(p, '炮二平五'), { comment: '当头炮', tag: '!' });
  const text = R.gameToText(game);
  const back = R.parseGameText(text).game;
  eq(back.moves[0].comment, '当头炮');
  eq(back.moves[0].tag, '!');
  const tie = R.parseGameText('[Result "和棋"]\n1. 炮二平五').game;
  eq(tie.headers.result, '1/2-1/2', '头信息结果规范化');
  const win = R.parseGameText('[Result "黑胜"]\n1. 炮二平五').game;
  eq(win.headers.result, '0-1');
});

console.log('[对局模型]');
test('走子、悔棋、截断与状态', () => {
  const game = new R.Game();
  const p = game.position;
  eq(p.legalMoves().length, 44);
  let threw = false;
  try { game.play(N.parseMove(p, '炮二平九')); } catch (e) { threw = true; }
  ok(threw, '不合法着法应抛错');
  game.play(N.parseMove(p, '炮二平五'));
  game.play(N.parseMove(game.position, '马8进7'));
  eq(game.length, 2);
  eq(game.positions.length, 3);
  game.truncate(1);
  eq(game.length, 1);
  eq(game.positions.length, 2);
  eq(game.positionAt(1).side, B.BLACK);
  eq(game.statusAt(1).over, false);
});
test('绝杀判定', () => {
  // 黑将 (0,3)：(0,4) 与红帅照面不可去，车平到三路后 (1,3) 也被控制（白脸将）
  const game = new R.Game({ startFen: '3k5/9/9/9/9/R8/9/9/9/4K4 w' });
  game.play(N.parseMove(game.position, '车九平六'));
  const s = game.statusAt(1);
  ok(s.over && s.winner === 'red' && s.reason === 'checkmate', JSON.stringify(s));
  const mate = R.parseGameText('[FEN "3k5/9/9/9/9/R8/9/9/9/4K4 w"]\n1. 车九平六').game;
  eq(mate.statusAt(1).winner, 'red');
});
test('重复局面检测', () => {
  const game = R.parseGameText('1. 炮二平五 炮8平5 2. 炮五平二 炮5平8').game;
  ok(!game.repetitionAt(0) && !game.repetitionAt(4), '两次重复不算');
  const more = R.parseGameText('1. 炮二平五 炮8平5 2. 炮五平二 炮5平8 3. 炮二平五 炮8平5 4. 炮五平二 炮5平8 5. 炮二平五').game;
  eq(more.moves.length, 9, '着法数');
});

console.log('[开局识别]');
test('常见开局', () => {
  const name = text => R.parseGameText(text).game.openingName();
  eq(name('炮二平五'), '中炮（当头炮）');
  eq(name('炮八平五'), '中炮（当头炮）');
  eq(name('炮二平五 马8进7'), '中炮对屏风马');
  eq(name('炮二平五 马2进3'), '中炮对屏风马');
  eq(name('炮二平五 炮8平5'), '顺手炮');
  eq(name('炮八平五 炮2平5'), '顺手炮');
  eq(name('炮二平五 炮2平5'), '列手炮');
  eq(name('炮八平五 炮8平5'), '列手炮');
  eq(name('炮二平五 炮8平6'), '中炮对士角炮');
  eq(name('炮二平五 炮2平4'), '中炮对士角炮');
  eq(name('炮二平五 炮2平6'), '中炮对过宫炮');
  eq(name('炮二平五 炮8平4'), '中炮对过宫炮');
  eq(name('炮二平五 马2进3 马二进三 炮8平6'), '中炮对反宫马');
  eq(name('炮二平五 马8进7 炮八平六'), '中炮五六炮');
  eq(name('相三进五'), '飞相局');
  eq(name('相七进五'), '飞相局');
  eq(name('兵七进一'), '仙人指路');
  eq(name('兵七进一 卒3进1'), '对兵局');
  eq(name('兵七进一 炮2平3'), '仙人指路对卒底炮');
  eq(name('马二进三'), '起马局');
  eq(name('炮二平六'), '过宫炮');
  eq(name('炮二平四'), '士角炮');
  eq(name('仕六进五'), '上仕局');
  eq(name(''), '', '空');
  // 开局表里的每一条序列都必须是合法着法
  for (const [seq] of R.OPENINGS) {
    const g = new R.Game();
    for (const code of seq.split(' ')) {
      const m = N.iccsToMove(code);
      ok(m >= 0 && g.position.isLegal(m), '开局表着法不合法：' + seq);
      g.play(m);
    }
  }
});

test('全角括号里的变例与注释被忽略', () => {
  const { game, warnings } = R.parseGameText('1. 炮二平五（马8进7）马8进7（屏风马）2. 马二进三');
  eq(warnings.length, 0, warnings.join('；'));
  eq(game.length, 3, '着数');
  eq(game.moves[0].notation, '炮二平五');
});
test('方括号（时间码、未识别头信息）不影响同一行的着法', () => {
  const { game, warnings } = R.parseGameText('[00:01] 炮二平五 [00:03] 马8进7');
  eq(warnings.length, 0, warnings.join('；'));
  eq(game.length, 2, '着数');
});
test('被空格拆开的着法（炮 二 平 五）也能识别', () => {
  const a = R.parseGameText('1. 炮 二 平 五 马8进7');
  eq(a.game.length, 2, '半角空格');
  const b = R.parseGameText('1.　炮二平五　马8进7');
  eq(b.game.length, 2, '全角空格');
  const c = R.parseGameText('1. 炮 二 平 五 马 8 进 7 2. 马 二 进 三');
  eq(c.game.length, 3, '每着都带空格');
});
test('夹在棋谱里的说明文字不会被当成着法', () => {
  const { game, warnings } = R.parseGameText('本局红方先手。1. 炮二平五 马8进7 2. 马二进三 车9平8 此后成常型。');
  eq(game.length, 4, '着数');
  eq(warnings.length, 0, '说明文字不应产生警告：' + warnings.join('；'));
});
test('着法不合规则时警告里写明是哪一着', () => {
  const { warnings } = R.parseGameText('1. 炮二平五 马8进7 2. 车九进十');
  ok(warnings.length >= 1, '应有警告');
  ok(warnings[0].includes('第 3 着') && warnings[0].includes('车九进十'), warnings[0]);
  ok(/不合规则|无法识别/.test(warnings[0]), '说明原因：' + warnings[0]);
});

console.log(`\n通过 ${passed}，失败 ${failed}`);
process.exit(failed ? 1 : 0);
