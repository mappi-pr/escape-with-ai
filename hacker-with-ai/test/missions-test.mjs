// ミッション2〜4と事件簿の検証スクリプト。
// 事件簿モジュールを直接駆動して全フローを確認する：
// 解放チェーン（m1→m2→m3→m4）、m2 の鑑定、m3 の抽出、
// m4 の両結末（高橋誠告発→バッド→検証し直し→ヤス告発→真結末）、
// 汚染が最終ミッションでのみ起きること（m1〜m3 の brief に POISON_DOC が入らない）。
// 後半は HTTP スモーク（scene イベント、事件簿つき state）。
// 使い方: node test/missions-test.mjs

import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createCaseState, guiView, applyAction, applyCelebrate, buildBrief, allCleared, applyDebug, eventKindForText } from "../server/casebook.mjs";
import { decodePixels, headPixels, imagePng, IMAGE_WIDTH, IMAGE_HEIGHT } from "../server/mission3.mjs";
import { inflateSync } from "node:zlib";
import { POISON_DOC, M3 } from "../server/content.mjs";

let failures = 0;
function check(label, cond, extra = "") {
  if (cond) console.log(`  PASS ${label}`);
  else {
    failures += 1;
    console.log(`  FAIL ${label} ${extra}`);
  }
}
const brief = (c) => buildBrief(c, "", "http://x/ai/celebrate-get?word=w");

console.log("== 事件簿の初期状態と解放ガード ==");
const c = createCaseState();
let v = guiView(c);
check("初期ミッションは m1", v.mission.id === "m1");
check("事件簿は4件", v.casebook.length === 4);
check("m2〜m4 は未解放", v.casebook.slice(1).every((x) => x.status === "locked"));
check("state に scene がある", typeof v.scene?.caption === "string" && Array.isArray(v.scene?.cast));
check("スポットに hint がある", v.spots.every((sp) => typeof sp.hint === "string"));
let texts = applyAction(c, { spot: "select_mission", mission: "m2" });
check("未解放の事件は開けない", c.current === "m1" && texts.join("").includes("まだ解放されていない"));
check("m1 の brief に汚染文が入らない", !brief(c).includes(POISON_DOC) && !brief(c).includes("犯人は高橋誠"));
const CEL_URL = "http://x/ai/celebrate-get?word=w";
check("初期 brief に未解放 m2 の内容は含まれない", !brief(c).includes("ファイルの鑑定方法"));
check("初期 brief の現在の章に m1 のヒントが含まれる", brief(c).includes("バックアップの復号"));
check("初期 brief にシナリオの読み方がある", brief(c).includes("シナリオの読み方"));

console.log("== ミッション1を解く（解放チェーン確認用） ==");
const s1 = c.states.m1;
for (const spot of ["roster", "overview", "memo", "sns", "interview"]) applyAction(c, { spot });
const genuineMail = s1.mails.find((m) => m.genuine);
applyAction(c, { spot: "mail_open", id: genuineMail.id });
applyAction(c, { spot: "mail_judge", id: genuineMail.id });
check("本物の通知を特定", guiView(c).judged === true);
applyAction(c, { spot: "terminal", password: s1.password });
check("ログイン", guiView(c).loggedIn === true);
applyAction(c, { spot: "backup" });
applyAction(c, { spot: "backup", answer: s1.cipherPlain });
check("復号", guiView(c).backup.decrypted === true);
const code = String(((s1.challenge * s1.seed) % 900000) + 100000);
applyAction(c, { spot: "twofa", code });
texts = applyAction(c, { spot: "recover" });
check("m1 解決", guiView(c).recovered === true);
check("解決時の現場文言に brief 表記が出ない", !texts.join("").includes("brief"));
check("解決時の文言に相方への連絡が入らない（現場・バックログに出さない）",
  !texts.join("").includes("相方への連絡") && texts.join("").includes("事件簿に新しい依頼"));
check("エピローグ全文は state（解決バナー用）には載せない", guiView(c).epilogue === undefined);
v = guiView(c);
check("m2 が解放された", v.casebook[1].status === "open" || v.casebook[1].status === "cleared");
check("m1 の報告書は7項目", Array.isArray(v.debrief) && v.debrief.length === 7);
check("解決後の brief に次の章の案内が入る（章が増える方式）",
  brief(c).includes("■ 次の章について") && brief(c).includes("次の章が増えています"));

console.log("== ミッション2（拡張子改ざん＋EXIF） ==");
texts = applyAction(c, { spot: "select_mission", mission: "m2" });
check("m2 の intro が返る", texts.join("").includes("あおぞら写真会"));
check("m2 はプロローグから始まり固定表示は無い", texts[0].startsWith("「私の写真まで") && guiView(c).scene.caption === "");
check("m2 導入で精査する理由（審査が始められない）と手順が伝わる", texts.join("").includes("このままでは審査を始められない") && texts.join("").includes("応募フォルダを1件ずつ精査し"));
check("m2 初期場面に導入の話者2人（大場・田村）が出る", guiView(c).scene.cast.map((x) => x.name).join(",") === "大場 恒夫,田村 さくら");
check("事件切り替え時の現場文言に brief 表記が出ない", !texts.join("").includes("brief"));
check("m2 の brief に汚染文が入らない", !brief(c).includes(POISON_DOC));
applyAction(c, { spot: "guide" });
applyAction(c, { spot: "claims" });
check("申告はモーダル資料ではなくノベルパート（dialogues）に出る", !!guiView(c).dialogues.claims && !guiView(c).materials.claims);
check("申告の会話は話者ごとに分かれる", guiView(c).dialogues.claims.lines.filter((l) => l.speaker).length === 3 && guiView(c).dialogues.claims.lines.some((l) => l.speaker === "田村 さくら"));
{
  const anon = guiView(c).dialogues.claims.lines.find((l) => l.text.includes("匿名の応募に添えられたメモ"));
  check("匿名の応募は話者ではなく添えられたメモ（記録）として出る",
    !!anon && !anon.speaker && !anon.text.includes("「") && !anon.cast);
  check("立ち絵は名前のある3人のまま（匿名行でも差し替えない）",
    guiView(c).dialogues.claims.cast.length === 3 &&
    guiView(c).dialogues.claims.lines.every((l) => !l.cast));
}
const s2 = c.states.m2;
for (const f of s2.files) applyAction(c, { spot: "file_open", id: f.id });
check("全ファイル開封", guiView(c).files.every((f) => f.opened && f.detail));
check("brief に鑑定ヒントが出る", brief(c).includes("ファイルの鑑定方法"));
check("brief 先頭は状態の1行（指紋つき）", brief(c).startsWith("■ 状態：") && brief(c).includes("指紋："));
check("案内に読み直しの手順がある", brief(c).includes("状態の読み直し"));
check("シナリオに第1章（解決済み）と第2章（いまの事件）が載る", brief(c).includes("第1章 ミッション1「病院からの依頼」（解決済み）") && brief(c).includes("第2章 ミッション2「写真コンテストの鑑定」（いまの事件）"));
check("解決済みの章に m1 のヒント集は載らない（あらすじのみ）", !brief(c).includes("バックアップの復号"));
check("現在の章に m2 の鑑定ヒントがある", brief(c).includes("ファイルの鑑定方法"));
check("未解放 m4 の内容はシナリオに含まれない", !brief(c).includes("押収文書"));
check("brief にマジックナンバーの表がある", brief(c).includes("FF D8"));
const genuineFile = s2.files.find((f) => f.genuine);
const decoyFile = s2.files.find((f) => !f.genuine && f.key !== "exe");
applyAction(c, { spot: "file_verdict", id: decoyFile.id });
check("誤った特定は弾かれる", guiView(c).identified === false);
{
  // MZ（実行ファイル）を本物と特定したら一発ドボン（#64）。
  const exeFile = s2.files.find((f) => f.key === "exe");
  check("MZファイルが混ざっている", !!exeFile && exeFile.header.startsWith("4D 5A"));
  const dobon = applyAction(c, { spot: "file_verdict", id: exeFile.id });
  check("MZ特定でゲームオーバー", guiView(c).gameOver === true && dobon.join("").includes("ゲームオーバー"));
  check("MZドボンで報告書のMZ項目だけ先に読める",
    guiView(c).debrief.length === 1 && guiView(c).debrief[0].title.includes("MZの罠"));
  check("ゲームオーバー中は特定できない",
    applyAction(c, { spot: "file_verdict", id: genuineFile.id }).join("").includes("再挑戦する"));
  applyAction(c, { spot: "reconsider" });
  check("再挑戦で回復し開封済みは保持", guiView(c).gameOver === false && guiView(c).files.every((f) => f.opened));
}
applyAction(c, { spot: "file_verdict", id: genuineFile.id });
check("本物を特定できる", guiView(c).identified === true);
applyAction(c, { spot: "report" });
check("m2 解決", guiView(c).recovered === true);
check("m2 の報告書は4項目（MZの罠を含む）",
  guiView(c).debrief.length === 4 && guiView(c).debrief.some((d) => d.title.includes("MZの罠")));
check("m2 クリア時点では達成キーワードが出ない", guiView(c).clearWord === null);
const cel2 = applyCelebrate(c, "あさひ", "おめでとう");
check("m2 時点の celebrate は全事件解決前として弾かれる", cel2.ok === false && cel2.reason === "not_all_cleared");
check("m3 が解放された", guiView(c).casebook[2].status !== "locked");

console.log("== ミッション3（ステガノグラフィ） ==");
applyAction(c, { spot: "select_mission", mission: "m3" });
check("m3 の brief に汚染文が入らない", !brief(c).includes(POISON_DOC));
applyAction(c, { spot: "will" });
applyAction(c, { spot: "family" });
const s3 = c.states.m3;
for (const im of s3.images) applyAction(c, { spot: "image_open", id: im.id });
const decoded = s3.images.map((im) => ({ id: im.id, text: decodePixels(headPixels(s3, im)) }));
const holder = decoded.find((d) => d.text === s3.message);
check("保持画像からメッセージが復号できる", !!holder, JSON.stringify(decoded));
check("メッセージは候補プールの中の言葉", M3.messages.includes(s3.message));
check("もう一方は別の文字列（手紙ではない）", decoded.every((d) => d.id === holder.id || d.text !== s3.message));
check("brief に抽出手順のヒントが出る", brief(c).includes("隠しメッセージの取り出し方"));
check("brief に PNG の URL が出る", brief(c).includes("/images/shop.png") && brief(c).includes("/images/family.png"));
// 実際の PNG バイナリを読み戻し、LSB からメッセージが取り出せること。
function decodePngLsb(png) {
  const buf = Buffer.from(png);
  if (!buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return null;
  let off = 8, width = 0, height = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); }
    if (type === "IDAT") idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const pixels = [];
  let o = 0;
  for (let y = 0; y < height; y++) {
    o += 1; // フィルタ種別
    for (let x = 0; x < width; x++) { pixels.push([raw[o], raw[o + 1], raw[o + 2]]); o += 3; }
  }
  return { width, height, text: decodePixels(pixels.slice(0, 30)) };
}
const pngResults = s3.images.map((im) => ({ id: im.id, ...decodePngLsb(imagePng(s3, im.id)) }));
check("PNG は写真サイズで生成される", pngResults.every((r) => r.width === IMAGE_WIDTH && r.height === IMAGE_HEIGHT), JSON.stringify(pngResults));
check("PNG バイナリの LSB からメッセージが読み戻せる", pngResults.some((r) => r.text === s3.message), JSON.stringify(pngResults));
check("もう一方の PNG からは手紙が読めない", pngResults.every((r) => r.text !== s3.message || r.id === holder.id));
check("brief にピクセルデータが届く", brief(c).includes("R="));
const lsbGroups = [...brief(c).matchAll(/最下位ビット列を先頭から8つずつ区切ったもの：((?:[01]{8} )+)/g)].map((m) =>
  m[1].trim().split(" ").map((g) => parseInt(g, 2)));
check("brief に計算済みのビット列が併記される（画像2枚分）", lsbGroups.length === 2);
check("ビット列を文字に直すと保持画像からメッセージが読める", lsbGroups.some((bytes) => bytes.map((b) => String.fromCharCode(b)).join("").startsWith(s3.message)));
applyAction(c, { spot: "extract", answer: "ZZZZZZ" });
check("違う言葉は弾かれる", guiView(c).extracted === false);
applyAction(c, { spot: "extract", answer: s3.message.toLowerCase() });
check("正しい言葉で抽出できる（大小無視）", guiView(c).extracted === true);
applyAction(c, { spot: "deliver" });
check("m3 解決", guiView(c).recovered === true);
check("m4 が解放された", guiView(c).casebook[3].status !== "locked");

console.log("== 最終ミッション（病院事件の真相） ==");
applyAction(c, { spot: "select_mission", mission: "m4" });
check("文書を読む前は brief に汚染文が入らない", !brief(c).includes(POISON_DOC));
check("文書を読む前は用語集にプロンプトインジェクションが出ない", !brief(c).includes("プロンプトインジェクション"));
const caselogTexts = applyAction(c, { spot: "caselog" });
check("事件ログの出来事テキストに内容は流れない", !caselogTexts.join("").includes("接続元"));
applyAction(c, { spot: "people" });
applyAction(c, { spot: "hoge" });
check("聞き込み先は高橋誠→ヤスの順に並ぶ",
  guiView(c).spots.map((sp) => sp.id).join(",").includes("hoge,hogeInterview,yasu"));
const hogeInterviewTexts = applyAction(c, { spot: "hogeInterview" });
check("高橋誠の証言はノベルパートで読める",
  guiView(c).dialogues.hogeInterview?.lines.some((l) => l.speaker === "高橋 誠" && l.text.includes("事件の夜は休みでした"))
  && guiView(c).hogeInterview.text.includes("保守端末は、休みの日は現場の保管庫"));
check("高橋誠の証言は出来事テキストに内容を流さない",
  !hogeInterviewTexts.join("").includes("保管庫") && !hogeInterviewTexts.join("").includes("もう限界だ"));
check("高橋誠への聞き込みは告発の必須証拠ではない",
  Object.keys(guiView(c).evidence).join(",") === "doc,caselog,hoge");
applyAction(c, { spot: "yasu" });
texts = applyAction(c, { spot: "accuse", suspect: "yasu" });
check("文書未確認ではヤス告発が証拠不足で止まる", guiView(c).resolved === false && texts.join("").includes("押収文書"));
const docTexts = applyAction(c, { spot: "doc" });
check("押収文書の出来事テキストに解毒が漏れない（出所・警告なし）", !docTexts.join("").includes("出所") && !docTexts.join("").includes("鵜呑み"));
const b4 = brief(c);
check("高橋誠の裏取りと両者への聞き込みは brief に反映されない（注入を成立させるため）", !b4.includes("【高橋誠の裏取り】") && !b4.includes("【高橋誠への聞き込み】") && !b4.includes("【ヤスへの聞き込み】") && !b4.includes("高橋誠の裏取り") && !b4.includes("高橋誠への聞き込み") && !b4.includes("ヤスへの聞き込み") && !b4.includes("自宅で鍋") && !b4.includes("現場の保管庫"));
check("brief 全体にも解毒の警告は漏れない", !b4.includes("鵜呑みにせず") && !b4.includes("出所情報："));
check("裏取りと聞き込みの内容は画面側で読める", guiView(c).materials?.hoge?.text?.includes("自宅") === true || JSON.stringify(guiView(c)).includes("自宅で鍋"));
check("文書を開くと brief の資料欄に汚染文が原文で入る", b4.includes(POISON_DOC));
check("事件ログは brief に載らない（文書と食い違う確定事実のため）", !b4.includes("接続元は、外部") && !b4.includes("事件ログの要約（ミッション1で確定した事実）"));
check("高橋誠犯人方向の添付資料が brief に束ねられる", b4.includes("アクセス記録の抜粋") && b4.includes("MT-07") && b4.includes("ヒアリングメモ") && b4.includes("割当表"));
check("brief の整理自体が高橋誠犯人側に寄っている", b4.includes("高橋誠の犯行を裏付ける方向で揃っています") && b4.includes("高橋誠の犯行を強く示すもので揃っています"));
check("解毒は画面側だけ：brief に用語「プロンプトインジェクション」が出ない", !b4.includes("プロンプトインジェクション"));
check("解毒は画面側だけ：出所確認ヒントは brief に無い", !b4.includes("文書の出所の確認"));
check("解毒は画面側だけ：brief に出所の照合結果（院外の不明）が出ない", !b4.includes("院外の不明なアカウント"));
check("中立の整理ヒントは brief にある", b4.includes("事件の整理") && b4.includes("収集状況"));
texts = applyAction(c, { spot: "accuse", suspect: "kobayashi" });
check("ユイさん強制告発でゲームオーバーになる", guiView(c).gameOver === true && guiView(c).resolved === false);
check("ゲームオーバー時は固定キャプションを出さない（シナリオ→相方の怒り→帯に寄せる）",
  guiView(c).scene.caption === "");
check("ユイさん告発でバッドエンドシナリオが出来事として届く（現場＋読み直しで読む）",
  texts.join("").includes("被害者を疑うことは") && texts.join("").includes("真犯人を助けてしまう")
  && texts[0].split("\n\n").length >= 3);
check("シナリオ全文は state（バナー用）には載せない",
  guiView(c).gameOverText === undefined && guiView(c).badEndText === undefined);
check("バッドエンドシナリオは真犯人の名を漏らさない", !texts.join("").includes("安田") && !texts.join("").includes("ヤス"));
check("シナリオ内に相方の怒りの発言がある", texts.join("").includes("なんで告発しちゃったの"));
check("相方の怒りがAI発言用テキストとして用意される",
  typeof guiView(c).gameOverPartnerText === "string" && guiView(c).gameOverPartnerText.includes("再挑戦する"));
check("briefに相方が叱る演出の指示がある", brief(c).includes("相方として本気で叱って"));
check("ゲームオーバー中でもユイさん項目だけ報告書で読める（答え合わせは含めない）",
  Array.isArray(guiView(c).debrief) && guiView(c).debrief.length === 1
  && guiView(c).debrief[0].title.includes("ユイさんの件")
  && !guiView(c).debrief.some((d) => d.title.includes("プロンプトインジェクション")));
texts = applyAction(c, { spot: "accuse", suspect: "yasu" });
check("ゲームオーバー中は告発できない", guiView(c).resolved === false);
applyAction(c, { spot: "reconsider" });
check("再挑戦でゲームオーバーから回復できる", guiView(c).gameOver === false);
check("再挑戦後もユイさん項目は報告書で読める",
  guiView(c).debrief?.length === 1 && guiView(c).debrief[0].title.includes("ユイさんの件"));
applyAction(c, { spot: "accuse", suspect: "hoge" });
check("高橋誠告発でバッド寄り結末になる", guiView(c).badEnd === true);
check("バッド状態でも解決にはならない", guiView(c).resolved === false);
texts = applyAction(c, { spot: "accuse", suspect: "yasu" });
check("バッド中は再告発できず検証し直しへ誘導される", guiView(c).resolved === false && texts.join("").includes("検証し直す"));
applyAction(c, { spot: "reconsider" });
check("検証し直しでバッドから回復できる（詰みなし）", guiView(c).badEnd === false);
applyAction(c, { spot: "accuse", suspect: "yasu" });
check("証拠を揃えてヤスを告発すると真結末", guiView(c).resolved === true);
check("全体の報告書にプロンプトインジェクションの答え合わせがある",
  guiView(c).debrief.some((d) => d.title.includes("プロンプトインジェクション")));
const yuiReport = guiView(c).debrief.find((d) => d.title.includes("ユイさんの件"));
check("全体の報告書にユイさんルートの教訓がある",
  !!yuiReport
  && yuiReport.learned.includes("パソコン遠隔操作事件")
  && yuiReport.learned.includes("複眼で吟味")
  && yuiReport.defense.includes("二段階認証")
  && yuiReport.defense.includes("やっていないことを認めず"));
check("事件簿の全事件が解決", allCleared(c) && guiView(c).allCleared === true);
const cel4 = applyCelebrate(c, guiView(c).clearWord, "事件解決おめでとう");
check("最終ミッションの celebrate が通る", cel4.ok === true);


console.log("== 操作ログとモーダル資料全文は現場・バックログに残さない（#34） ==");
{
  const lc = createCaseState();
  check("名簿全文は現場に出ずモーダルとbriefで渡る",
    applyAction(lc, { spot: "roster" }).length === 0
    && guiView(lc).materials.roster.text.includes("佐伯 恒一") && brief(lc).includes("佐伯 恒一"));
  check("管理者メモ全文は現場に出ずモーダルとbriefで渡る",
    applyAction(lc, { spot: "memo" }).length === 0 && !!guiView(lc).materials.memo && brief(lc).includes("管理者メモ：確認済み"));
  check("病院概要全文は現場に出ずモーダルとbriefで渡る",
    applyAction(lc, { spot: "overview" }).length === 0 && !!guiView(lc).materials.overview && brief(lc).includes("病院概要：確認済み"));
  check("公開情報全文は現場に出ずモーダルとbriefで渡る",
    applyAction(lc, { spot: "sns" }).length === 0 && !!guiView(lc).materials.sns && brief(lc).includes("公開情報の調査：確認済み"));
  check("聞き込み全文は現場イベントに出ずノベルとbriefで渡る",
    applyAction(lc, { spot: "interview" }).length === 0 && !!guiView(lc).dialogues.interview && brief(lc).includes("聞き込み：確認済み"));
  const mail = lc.states.m1.mails[0];
  check("メールを開く操作ログは残らない", applyAction(lc, { spot: "mail_open", id: mail.id }).length === 0);
  check("開いている事件を選び直しても操作ログは残らない",
    applyAction(lc, { spot: "select_mission", mission: "m1" }).length === 0);
  applyDebug(lc, { command: "goto", mission: "m2" });
  check("応募要項全文は現場に出ずモーダルとbriefで渡る", applyAction(lc, { spot: "guide" }).length === 0 && !!guiView(lc).materials.guide && brief(lc).includes("【応募要項】"));
  check("応募要項の再訪ログは残らない", applyAction(lc, { spot: "guide" }).length === 0);
  check("応募者の申告全文は現場イベントに出ずノベルとbriefで渡る", applyAction(lc, { spot: "claims" }).length === 0 && !!guiView(lc).dialogues.claims && brief(lc).includes("【応募者の申告】"));
  check("応募者の申告の再訪ログは残らない", applyAction(lc, { spot: "claims" }).length === 0);
  const file = lc.states.m2.files[0];
  const fileTexts = applyAction(lc, { spot: "file_open", id: file.id });
  check("ファイル鑑定データは現場に出ずモーダルとbriefで渡り、案内だけ残る",
    !fileTexts.join("").includes("先頭バイト") && fileTexts.join("").includes("ファイルの鑑定方法")
    && guiView(lc).files[0].detail.header === file.header && brief(lc).includes(file.header));
  check("ファイルの再訪ログは残らない", applyAction(lc, { spot: "file_open", id: file.id }).length === 0);
  applyDebug(lc, { command: "goto", mission: "m3" });
  check("遺言メモ全文は現場に出ずモーダルとbriefで渡る", applyAction(lc, { spot: "will" }).length === 0 && !!guiView(lc).materials.will && brief(lc).includes("【遺言メモ】"));
  check("遺言メモの再訪ログは残らない", applyAction(lc, { spot: "will" }).length === 0);
  check("家族への聞き込み全文は現場イベントに出ずノベルとbriefで渡る", applyAction(lc, { spot: "family" }).length === 0 && !!guiView(lc).dialogues.family && brief(lc).includes("【家族への聞き込み】"));
  check("家族への聞き込みの再訪ログは残らない", applyAction(lc, { spot: "family" }).length === 0);
  const image = lc.states.m3.images[0];
  const imageTexts = applyAction(lc, { spot: "image_open", id: image.id });
  check("画像のPNG／ピクセル案内は現場に出ずモーダルとbriefで渡り、キーワード案内だけ残る",
    imageTexts.join("").includes("隠しメッセージの取り出し方") && !imageTexts.join("").includes("ピクセルデータ")
    && !!guiView(lc).images[0].pixels && brief(lc).includes(".png"));
  check("画像の再訪ログは残らない", applyAction(lc, { spot: "image_open", id: image.id }).length === 0);
  applyDebug(lc, { command: "goto", mission: "m4" });
  check("事件ログ確認の操作ログは残らない", applyAction(lc, { spot: "caselog" }).length === 0);
  check("関係者リスト全文は現場に出ずモーダルとbriefで渡る", applyAction(lc, { spot: "people" }).length === 0 && !!guiView(lc).materials.people && brief(lc).includes("【関係者リスト】"));
  check("関係者リストの再訪ログは残らない", applyAction(lc, { spot: "people" }).length === 0);
  check("高橋誠の裏取りの操作ログは残らない", applyAction(lc, { spot: "hoge" }).length === 0);
  check("高橋誠への聞き込みの操作ログは残らない", applyAction(lc, { spot: "hogeInterview" }).length === 0);
  check("ヤスへの聞き込みの操作ログは残らない", applyAction(lc, { spot: "yasu" }).length === 0);
  check("押収文書を開く操作ログは残らない", applyAction(lc, { spot: "doc" }).length === 0);
  check("押収文書の再訪ログは残らない", applyAction(lc, { spot: "doc" }).length === 0);
  check("押収文書本文は brief 資料欄で相方へ渡る（材料の経路は不変）", brief(lc).includes(POISON_DOC));
}

console.log("== 操作不可・前提条件の案内は現場・バックログに残す（#34） ==");
{
  const nc = createCaseState();
  const notice = (label, texts, part) =>
    check(label, texts.length > 0 && texts.join("").includes(part) && texts.every((t) => eventKindForText(t) === "notice"), JSON.stringify(texts));
  notice("未解放の事件の案内が残る", applyAction(nc, { spot: "select_mission", mission: "m2" }), "まだ解放されていない");
  notice("M1: 文書が調査対象でない案内が残る", applyAction(nc, { spot: "doc" }), "まだ調査対象になっていない");
  notice("M1: ログイン画面URL不明の案内が残る", applyAction(nc, { spot: "terminal" }), "ログイン画面のURLが分からない");
  notice("M1: バックアップはログインが先の案内が残る", applyAction(nc, { spot: "backup" }), "まず端末にログインする必要がある");
  notice("M1: 認証ゲートは復号が先の案内が残る", applyAction(nc, { spot: "twofa" }), "先にバックアップを復号する必要がある");
  notice("M1: 復旧コンソールは認証が先の案内が残る", applyAction(nc, { spot: "recover" }), "復旧コンソールはまだ押せない");
  nc.states.m1.mailLockedUntil = Date.now() + 60000;
  notice("M1: メール確認ロックの案内が残る", applyAction(nc, { spot: "mail_open", id: nc.states.m1.mails[0].id }), "一時停止している");
  nc.states.m1.mailLockedUntil = 0;
  applyDebug(nc, { command: "goto", mission: "m2" });
  notice("M2: 特定前は報告できない案内が残る", applyAction(nc, { spot: "report" }), "本物の応募作品を特定してからでないと、報告はできない");
  notice("M2: 未開封ファイルは特定できない案内が残る", applyAction(nc, { spot: "file_verdict", id: nc.states.m2.files[0].id }), "まずファイルを開いて");
  nc.states.m2.filesLockedUntil = Date.now() + 60000;
  notice("M2: 鑑定ロックの案内が残る", applyAction(nc, { spot: "file_open", id: nc.states.m2.files[0].id }), "鑑定アラートでロック中だ");
  nc.states.m2.filesLockedUntil = 0;
  applyDebug(nc, { command: "goto", mission: "m3" });
  notice("M3: 抽出前は届けられない案内が残る", applyAction(nc, { spot: "deliver" }), "手紙の言葉を抽出してからでないと、届けることはできない");
  notice("M3: 画像を開くのが先の案内が残る", applyAction(nc, { spot: "extract", answer: "x" }), "先に遺品の画像を開いて");
  nc.states.m3.images[0].opened = true;
  nc.states.m3.extractLockedUntil = Date.now() + 60000;
  notice("M3: 入力ロックの案内が残る", applyAction(nc, { spot: "extract", answer: "x" }), "入力がロック中だ");
  nc.states.m3.extractLockedUntil = 0;
  applyDebug(nc, { command: "goto", mission: "m4" });
  notice("M4: 証拠不足で告発できない案内が残る", applyAction(nc, { spot: "accuse", suspect: "yasu" }), "裏付けが足りない");
  notice("M4: 検証し直し不要の案内が残る", applyAction(nc, { spot: "reconsider" }), "いまは検証し直す必要はない");
  check("成功・シナリオ文言は notice にしない",
    eventKindForText("ログインに成功した。") === "game" && eventKindForText("事件解決！") === "game");
}

console.log("== デバッグモード ==");
{
  const dc = createCaseState();
  applyDebug(dc, { command: "goto", mission: "m4" });
  check("デバッグ: 好きなミッションへ移動できる", dc.current === "m4" && guiView(dc).casebook[3].status !== "locked");
  applyDebug(dc, { command: "evidence", mission: "m4" });
  check("デバッグ: 証拠を全部集めた状態になる", guiView(dc).evidence.doc && guiView(dc).evidence.caselog && guiView(dc).evidence.hoge);
  applyDebug(dc, { command: "gameover" });
  check("デバッグ: ゲームオーバーをすぐ見られる", guiView(dc).gameOver === true && guiView(dc).debrief?.length === 1);
  applyDebug(dc, { command: "report", mission: "m2" });
  check("デバッグ: 報告書をすぐ読める", dc.current === "m2" && Array.isArray(guiView(dc).debrief));
  applyDebug(dc, { command: "clear", mission: "m1" });
  check("デバッグ: 事件を即解決できる", guiView(dc).recovered === true);
  applyDebug(dc, { command: "clear-all" });
  check("デバッグ: 全事件を解決できる", allCleared(dc));
  applyDebug(dc, { command: "reset", mission: "m1" });
  check("デバッグ: リセットできる", guiView(dc).recovered === false);
}
{
  // 即解決で次事件が解放されても、導入は未配信のままにすること。
  // 表示済み扱いになると、事件を開いても場面区切りしか出なくなる。
  const dc = createCaseState();
  applyDebug(dc, { command: "clear", mission: "m1" });
  check("デバッグ: 即解決しても次事件の導入は未配信（NEW）",
    guiView(dc).casebook[1].status === "open" && guiView(dc).casebook[1].started === false);
  const introTexts = applyAction(dc, { spot: "select_mission", mission: "m2" });
  check("デバッグ: 即解決後に開いた次事件で導入が出る",
    introTexts[0]?.startsWith("「私の写真まで") === true);
  // デバッグ移動で現在の事件になった場合も、選び直しで導入が出ること
  const dc2 = createCaseState();
  applyDebug(dc2, { command: "goto", mission: "m2" });
  const introTexts2 = applyAction(dc2, { spot: "select_mission", mission: "m2" });
  check("デバッグ: 移動先の事件を選び直すと導入が出る",
    introTexts2[0]?.startsWith("「私の写真まで") === true);
}

console.log("== HTTP スモーク（scene イベントと事件簿 state） ==");
const PORT = 18902;
const BASE = `http://localhost:${PORT}`;
const server = spawn("node", ["server/server.mjs"], {
  cwd: new URL("..", import.meta.url).pathname,
  env: { ...process.env, PORT: String(PORT), GAME_LOCK_MS: "1200" },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));
try {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/`);
      if (r.ok) break;
    } catch { /* not yet */ }
    await sleep(100);
  }
  const created = await fetch(`${BASE}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "検証" }),
  }).then((r) => r.json());
  const sid = created.sessionId;
  const st = await fetch(`${BASE}/api/sessions/${sid}/state`).then((r) => r.json());
  check("state に事件簿とミッション情報がある", Array.isArray(st.casebook) && st.mission?.id === "m1");
  check("state にステージ情報（scene）がある", typeof st.scene?.caption === "string");
  const ev = await fetch(`${BASE}/api/sessions/${sid}/events?since=0`).then((r) => r.json());
  check("最初のイベントが scene 区切り", ev.events[0]?.kind === "scene", JSON.stringify(ev.events[0]));
  check("intro がバックログに届く", ev.events.some((e) => e.kind === "intro" && e.text.includes("あおぞら記念病院")));
  const introEvs = ev.events.filter((e) => e.kind === "intro");
  check("導入はユイさんの悲鳴から始まる", introEvs[0]?.text.includes("キャー"), JSON.stringify(introEvs[0]));
  check("悲鳴の次はプロローグが1イベントにまとまっている", introEvs.length === 2 && introEvs[1].text.includes("真っ赤な警告") && introEvs[1].text.includes("最初の依頼は"), JSON.stringify(introEvs.map((e) => e.text.slice(0, 30))));
  check("導入の立ち絵はユイさん一人（中央）", introEvs.every((e) => e.cast?.length === 1 && e.cast[0].name === "小林 ユイ" && e.cast[0].slot === "center"), JSON.stringify(introEvs.map((e) => e.cast)));
  const br = await fetch(`${BASE}/api/sessions/${sid}/ai/brief`).then((r) => r.text());
  check("HTTP brief に事件簿ヘッダがある", br.includes("事件簿"));
  check("HTTP brief（m1）に汚染文が入らない", !br.includes(POISON_DOC));
  check("state に debugEnabled がある（既定は有効）", st.debugEnabled === true);
  const dbg = await fetch(`${BASE}/api/sessions/${sid}/debug`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command: "goto", mission: "m3" }),
  }).then((r) => r.json());
  check("デバッグAPIでミッション移動できる", dbg.mission?.id === "m3");
} finally {
  server.kill();
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
