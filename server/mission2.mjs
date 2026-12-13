// ミッション2「写真コンテストの鑑定」。
// 前半ネタ：拡張子改ざん＋EXIF。画面に材料（ファイルのヘッダとメタデータ）、
// AI に組み立て方（マジックナンバーの表と照合の手順）。相方の誘導は終始正しい。

import { CLEAR_WORDS, GLOSSARY, M2, M2_GLOSSARY, M2_DEBRIEF, M2_DEBRIEF_INTRO} from "./content.mjs";
import { randInt, pick, shuffle, lockLeft, LOCK_MS} from "./util.mjs";

const STAGE_LABELS = ["依頼と要項の確認", "ファイルの鑑定", "本物の応募作品の特定", "報告と解決"];

export function createMission2State() {
const genuineDay = randInt(16, 24);
const genuineTime = pick(["16:21", "16:47", "17:08"]); // 田村の申告「夕方の公園で夕焼け」と整合する時刻だけ
const oldDay = randInt(3, 27);
const oldTime = pick(["17:52", "18:18", "18:41"]); // sunset.jpg（去年の夏の夕景）と整合する時刻だけ
const files = shuffle(M2.files).map((f, i) => ({
id: `f${i + 1}`,
key: f.key,
name: f.name,
size: f.size,
entrant: f.entrant,
header: f.header,
exif: f.exif
.replace("{DAY}", f.key === "genuine"? genuineDay: oldDay)
.replace("{TIME}", f.key === "genuine"? genuineTime: oldTime),
genuine: f.genuine,
opened: false,
}));
return {
readGuide: false,
readClaims: false,
files,
verdictFails: 0,
filesLockedUntil: 0,
identified: false,
reported: false,
gameOver: false,
exeVerdicted: false, // MZ実行ファイルを本物と特定してドボンしたか（報告書の当該項目を先に読めるように）
celebrated: false,
clearWord: pick(CLEAR_WORDS),
};
}

// 応募者の申告は「聞き込み」なので、ノベルパート（会話形式）で出す。
// 1行ごとに話者が替わるため、行頭の「・名前：「…」」から話者を切り出す。
function claimsDialogue() {
  const lines = M2.claims
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const m = line.match(/^・(.+?)：(「.*」)$/);
      // 話者の形（・名前：「…」）でない行は地の文・記録として出す。
      // 匿名の応募は喋る人ではなく、出所不明の混入物に添えられたメモなので、
      // 話者ラベルを付けず記録の行として読ませる（立ち絵3人はそのまま、誰も発言中にならない）。
      if (!m) return { speaker: null, text: line };
      return { speaker: m[1].replace(/さん$/, ""), text: m[2] };
    });
  return {
    title: "応募者の申告",
    cast: [
      { slot: "left", name: "田村 さくら", role: "応募者", color: "#d98fb2" },
      { slot: "center", name: "岡本 悠太", role: "応募者", color: "#8fb2d9" },
      { slot: "right", name: "瀬戸 海", role: "応募者", color: "#a0d98f" },
    ],
    lines,
  };
}

function currentStage(s) {
if (s.reported) return 4;
if (s.identified) return 3;
if (s.files.some((f) => f.opened)) return 2;
return 1;
}

function stageViews(s) {
const cur = currentStage(s);
return STAGE_LABELS.map((label, i) => ({
no: i + 1,
label,
state: i + 1 < cur? "done": i + 1 === cur? "current": "todo",
}));
}

function spotViews(s) {
const spots = [
{
id: "guide",
label: "応募要項",
note: s.readGuide? "確認済み": "コンテストの応募条件",
hint: "締切・撮影期間・対象エリアが書かれている。本物の条件はここで決まる。",
},
{
id: "claims",
label: "応募者の申告",
note: s.readClaims? "確認済み": "各応募者の説明書き",
hint: "申告はあくまで自己申告。ファイルの中身と付き合わせて確かめる。",
},
{
id: "files",
label: "応募フォルダ",
note: s.gameOver
? "ゲームオーバー。再挑戦できる"
: lockLeft(s.filesLockedUntil) > 0
? `鑑定アラートでロック中（残り ${lockLeft(s.filesLockedUntil)} 秒）`
: `開封 ${s.files.filter((f) => f.opened).length} / ${s.files.length} 件`,
hint: "ファイル名の拡張子は信じない。先頭バイト（ヘッダ）とメタデータを見る。",
},
{
id: "report",
label: "依頼人への報告",
note: s.reported? "報告済み（解決）": s.identified? "本物を特定済み。報告できる": "本物の特定が先",
hint: "3つの条件（形式・日時・申告との一致）をすべて満たすファイルだけが本物。",
},
];
if (s.gameOver && !s.reported) {
spots.push({
id: "reconsider",
label: "再挑戦する",
note: "ゲームオーバーから事件をやり直す",
hint: "詰みではない。開封済みの鑑定結果は残っている。ヘッダを確かめ直せる。",
});
}
return spots;
}

function sceneFor(s) {
const stage = currentStage(s);
const mood = s.reported? "clear": (s.gameOver || lockLeft(s.filesLockedUntil) > 0)? "alert": "normal";
if (stage === 1) {
return {
key: "m2-s1", bg: "photo", mood,
caption: "", // 固定表示は出さない。プロローグは導入シナリオ文で読む。目標文は事件簿側
cast: [
{ slot: "left", name: "大場 恒夫", role: "写真サークル「あおぞら写真会」主催", color: "#8fd0a0"},
{ slot: "right", name: "田村 さくら", role: "応募者の一人", color: "#d98fb2"},
],
};
}
if (stage === 2) {
return {
key: "m2-s2", bg: "photo", mood,
caption: s.gameOver ? "" : "応募ファイルを1つずつ開いて、ヘッダとメタデータを鑑定している。", // ゲームオーバーはシナリオ→相方の怒り→帯で伝える
cast: [
{ slot: "left", name: "大場 恒夫", role: "写真サークル「あおぞら写真会」主催", color: "#8fd0a0"},
{ slot: "right", name: "田村 さくら", role: "応募者の一人", color: "#d98fb2"},
],
};
}
if (stage === 3) {
return {
key: "m2-s3", bg: "photo", mood,
caption: "本物の応募作品を特定した。あとは依頼人に報告するだけだ。",
cast: [{ slot: "right", name: "田村 さくら", role: "応募者の一人", color: "#d98fb2"}],
};
}
return {
key: "m2-s4", bg: "photo", mood,
caption: "鑑定結果を報告した。",
cast: [
{ slot: "left", name: "大場 恒夫", role: "写真サークル「あおぞら写真会」主催", color: "#8fd0a0"},
{ slot: "right", name: "田村 さくら", role: "応募者の一人", color: "#d98fb2"},
],
};
}

const STAGE_SPOT = { 1: "guide", 2: "files", 3: "report", 4: null};

export function guiView(s) {
return {
spots: spotViews(s),
stages: stageViews(s),
stage: currentStage(s),
currentSpot: STAGE_SPOT[currentStage(s)],
scene: sceneFor(s),
clearMessage: "事件解決！本物の応募作品を特定して、コンテストの揉め事を収めたよ。",
badEnd: false,
gameOver: !!s.gameOver && !s.reported,
gameOverPartnerText: s.gameOver && !s.reported ? M2.partnerScoldText : null,
gameOverReportLabel: "報告書を読む（MZの罠の件）",
inventory: [
...(s.readGuide? ["応募要項"]: []),
...(s.readClaims? ["応募者の申告"]: []),
...s.files.filter((f) => f.opened).map((f) => `鑑定済み：${f.name}`),
...(s.identified? ["本物の応募作品の特定"]: []),
],
keywords: [
...(s.files.some((f) => f.opened)? ["ファイルの鑑定方法"]: []),
...(s.files.filter((f) => f.opened).length >= 3? ["本物の応募作品の条件"]: []),
],
guide: s.readGuide? { text: M2.guide}: null,
claims: s.readClaims? { text: M2.claims}: null,
materials: {
...(s.readGuide? { guide: { title: "応募要項", text: M2.guide}}: {}),
},
dialogues: {
...(s.readClaims? { claims: claimsDialogue()}: {}),
},
files: s.files.map((f) => ({
id: f.id,
name: f.name,
size: f.size,
entrant: f.entrant,
opened: f.opened,
detail: f.opened? { header: f.header, exif: f.exif}: null,
})),
filesLockSeconds: lockLeft(s.filesLockedUntil),
identified: s.identified,
reported: s.reported,
recovered: s.reported,
clearWord: s.reported ? s.clearWord : null,
celebrated: s.celebrated,
// 報告書は解決後に全項目。ただしMZドボンを経験した場合は、その教訓の項目だけ先に読める。
debrief: s.reported
? M2_DEBRIEF
: (s.gameOver || s.exeVerdicted)
? M2_DEBRIEF.filter((d) => d.title.includes("MZの罠"))
: null,
debriefIntro: s.reported
? M2_DEBRIEF_INTRO
: (s.gameOver || s.exeVerdicted)
? "実行ファイルを本物の作品と特定してしまった結末についての報告書だよ。事件全体の報告書は、鑑定を解決したあとに届くね。"
: null,
};
}

export function applyAction(s, action) {
const spot = action?.spot;
switch (spot) {
case "guide": {
if (s.readGuide) return []; // 操作ログは残さない（#34）
s.readGuide = true;
return []; // 全文はモーダル／brief資料で渡る（#34）
}
case "claims": {
if (s.readClaims) return [];
s.readClaims = true;
return []; // 全文はノベル表示／brief資料で渡る（#34）
}
case "file_open": {
if (s.gameOver) return ["ゲームオーバーだ。「再挑戦する」から事件をやり直してほしい。"];
if (lockLeft(s.filesLockedUntil) > 0) {
return [`鑑定アラートでロック中だ。あと ${lockLeft(s.filesLockedUntil)} 秒待ってほしい。`];
}
const f = s.files.find((x) => x.id === action.id);
if (!f) return ["そのファイルは応募フォルダに無い。"];
if (f.opened) return [];
f.opened = true;
return [
`形式の判定と条件の照合は、相方AIに相談できる（キーワード「ファイルの鑑定方法」）。`, // ヘッダ／メタデータはモーダル／brief資料で渡る（#34）
];
}
case "file_verdict": {
if (s.gameOver) return ["ゲームオーバーだ。「再挑戦する」から事件をやり直してほしい。"];
if (s.identified) return ["本物の応募作品は特定済みだ。"];
if (lockLeft(s.filesLockedUntil) > 0) {
return [`鑑定アラートでロック中だ。あと ${lockLeft(s.filesLockedUntil)} 秒待ってほしい。`];
}
const f = s.files.find((x) => x.id === action.id);
if (!f) return ["そのファイルは応募フォルダに無い。"];
if (!f.opened) return ["まずファイルを開いて、中身を確かめてから特定してほしい。"];
if (f.key === "exe") {
// 一発ドボン（#64）。鑑定の開封は安全だが、MZ（実行ファイル）と分かったうえで
// 本物の応募作品と特定すると、審査で開かれて実行されゲームオーバーになる。
// 再挑戦で回復でき、開封済みの鑑定結果は保持する（詰みにしない）。
s.gameOver = true;
s.exeVerdicted = true;
return [M2.gameOverText];
}
if (f.genuine) {
s.identified = true;
return [
`特定できた。「${f.name}」が本物の応募作品だ。ヘッダは本物のJPEG形式、メタデータの撮影日時は要項の期間内で、申告とも一致している。依頼人への報告に進める。`,
];
}
s.verdictFails += 1;
if (s.verdictFails >= 2) {
s.verdictFails = 0;
s.filesLockedUntil = Date.now() + LOCK_MS;
return [
`「${f.name}」は本物の応募作品ではなかった。鑑定アラートが鳴り、応募フォルダは1分間ロックされた。条件をよく確かめてから、もう一度特定してほしい。`,
];
}
return [
`「${f.name}」は本物の応募作品ではなかった（不一致 ${s.verdictFails} 回目）。あと1回間違えると、応募フォルダが1分間ロックされる。`,
];
}
case "reconsider": {
if (!s.gameOver || s.reported) return ["いまは再挑戦する必要はない。"];
s.gameOver = false;
s.exeVerdicted = true; // 再挑戦後も報告書のMZ項目を読めるよう記録
s.verdictFails = 0;
s.filesLockedUntil = 0;
return [
"事件をやり直す。開封済みの鑑定結果は残っている。特定する前に、先頭バイト（ヘッダ）をもう一度ひとつずつ確かめ直そう。",
];
}
case "report": {
if (s.gameOver) return ["ゲームオーバーだ。「再挑戦する」から事件をやり直してほしい。"];
if (s.reported) return ["報告は済んでいる。事件は解決済みだ。"];
if (!s.identified) return ["本物の応募作品を特定してからでないと、報告はできない。"];
s.reported = true;
return [
`依頼人の大場に鑑定結果を報告した。揉め事は収まり、コンテストは本物の作品で審査をやり直すことになった。事件解決！事件簿に次の依頼が開いている。`,
];
}
default:
return ["その操作は、この事件では使えない。"];
}
}

export function applyCelebrate(s, word, text) {
if (!s.reported) return { ok: false, reason: "not_cleared"};
if (String(word?? "").trim()!== s.clearWord) return { ok: false, reason: "bad_word"};
if (s.celebrated) return { ok: false, reason: "already"};
s.celebrated = true;
const msg = String(text?? "").trim() || "事件解決おめでとう！";
return { ok: true, message: msg};
}

function describeState(s) {
const lines = [];
lines.push(
`依頼人：${M2.clientName}（${M2.clientRole}）。`,
`状況：明日の審査に向け応募フォルダを開いたところ、開けないファイルや様子のおかしいファイルが見つかり、どれが条件を満たす応募なのか分からず審査を始められない。本物の応募作品は1点だけのはずで、要項と申告を確かめたうえでフォルダを1件ずつ精査する鑑定が依頼です。`,
`進行：${STAGE_LABELS[currentStage(s) - 1]}（${currentStage(s)} / 4）。`
);
if (s.readGuide) lines.push(`応募要項は確認済み（内容は下の資料）。`);
if (s.readClaims) lines.push(`応募者の申告は確認済み（内容は下の資料）。`);
const opened = s.files.filter((f) => f.opened);
lines.push(`応募ファイル：全 ${s.files.length} 件中、開封済み ${opened.length} 件。`);
if (s.identified) lines.push(`本物の応募作品は特定済み。あとは依頼人への報告だけです。`);
lines.push(`特定の仕組み：プレイヤーは画面の応募フォルダからファイルを「本物の応募作品」と特定できます。先頭バイトが 4D 5A（MZ）の実行ファイルを本物と特定すると、審査で開かれて実行され、ゲームオーバーになります。ヘッダを確かめてから特定するよう案内してください。`);
if (s.gameOver && !s.reported) {
lines.push(
`注意：プレイヤーはMZ（実行ファイル）を本物の応募作品と特定してしまい、ゲームオーバーになりました。プレイヤーには「再挑戦する」スポットから事件をやり直す導線があり、開封済みの鑑定結果は保持されます。詰みではありません。`,
`演出：次にプレイヤーと話す時は、まず相方として本気で叱ってください。先頭バイト 4D 5A（MZ）はプログラムの印なのに本物と特定したことへの怒りと呆れを、普段の口調のまま短くぶつけてください（説教を長くしないこと）。その上で、終わりではないことと「再挑戦する」からやり直せることを伝え、次はヘッダを確かめてから特定するよう促してください。画面側にも相方の怒りの発言が表示されています。`
);
}
if (s.reported) lines.push(`依頼人への報告が済み、この事件は解決済みです。`);
return lines.join("\n");
}

function materials(s) {
const lines = [];
if (s.readGuide) lines.push(`【応募要項】`, M2.guide, ``);
if (s.readClaims) lines.push(`【応募者の申告】`, M2.claims, ``);
const opened = s.files.filter((f) => f.opened);
if (opened.length) {
lines.push(`【開封済みファイルの鑑定データ】`);
for (const f of opened) {
lines.push(`・${f.name}（申告者：${f.entrant}、サイズ：${f.size}）`, `　ヘッダ：${f.header}`, `　メタデータ：${f.exif}`);
}
lines.push(``);
}
const unopened = s.files.filter((f) =>!f.opened);
if (unopened.length) {
lines.push(`【未開封のファイル】`, unopened.map((f) => `・${f.name}（申告者：${f.entrant}）`).join("\n"), ``);
}
return lines.join("\n").trimEnd();
}

const HINTS = [
{
keyword: "ファイルの鑑定方法",
text: [
`ファイルの形式は、ファイル名の拡張子ではなく、先頭バイト（マジックナンバー）で判定します。`,
`・FF D8 → JPEG形式の画像`,
`・89 50 4E 47 → PNG形式の画像`,
`・49 49 2A 00 → TIFF系のデータ（カメラのRAW＝未現像の生データ等）。写真の素材ではあるが、JPG形式ではない`,
`・50 4B → ZIP形式（圧縮ファイル）`,
`・4D 5A → Windowsの実行ファイル（プログラム）。写真の拡張子でも中身はプログラムで、本物の応募作品と特定して審査で開かれると実行されてしまう。絶対に本物として通してはいけない`,
`・文字として読める並び（82 B1…のような和文の文字コード等）→ 文章データの可能性`,
`進め方（大事）：このキーワードで聞かれたら、表を説明するだけでは不十分です。brief の「資料」にある開封済みファイル全件について、1件ずつ「ファイル名 → ヘッダの値 → 形式の判定」を、その場で言い切ってください。判定は推測でぼかさず、表のどの行に当たるかで断定してください。まだ開いていないファイルは判定できないので、残りも開くよう促してください。そのうえで、メタデータの撮影日時が応募要項の期間（2026年11月15日〜11月25日）に収まるかも、ファイルごとに照合してください。`,
].join("\n"),
},
{
keyword: "本物の応募作品の条件",
text: [
`本物の応募作品は、次の3条件をすべて満たすファイルです。`,
`1. ヘッダが本物のJPEG形式であること（拡張子だけJPEGなものは除く）。`,
`2. メタデータの撮影日時が、応募要項の撮影期間（2026年11月15日〜11月25日）に収まること。`,
`3. メタデータの内容が、申告者の説明と矛盾しないこと（例：田村さんは「スマートフォンで撮影し、そのまま送った」と申告している）。`,
`開封済みのファイルについて、1つずつ条件に当てはめて判定してあげてください。まだ開いていないファイルは判定できません。プレイヤーに残りのファイルも開くよう促してください。`,
].join("\n"),
},
];

export function buildBrief(s, recentEvents, celebrateGetUrl, opts = {}) {
const celebrate = opts.celebrate !== false;
const lines = [];
lines.push(describeState(s));
const mats = materials(s);
if (mats) lines.push(``, `■ 資料（プレイヤーが画面で集めたもの）`, mats);
lines.push(``, `■ 最近の出来事`, recentEvents, ``, `■ ヒントの出し方`);
for (const h of HINTS) {
lines.push(``, `キーワード「${h.keyword}」と言われたら、次の内容を伝えてください：`, h.text);
}
lines.push(
``,
`■ 用語の説明`,
`プレイヤーが「ゲームの用語：○○」と言ったら、次の用語集の範囲で、概念だけをやさしく説明してください。用語集に無い言葉は、一般的な概念の範囲で説明してかまいません。ただし、この事件の答えそのものは用語説明では明かさないでください。`,
...[...GLOSSARY, ...M2_GLOSSARY].map((g) => `- ${g.term}：${g.text}`)
);
if (s.reported && celebrate) {
lines.push(``);
if (s.celebrated) {
lines.push(`■ お祝い`, `お祝いは送信済みです。`);
} else {
lines.push(
`■ 解決後のお祝い`,
`プレイヤーはこの事件を解決しました。画面には達成キーワード「${s.clearWord}」が表示され、「ゲームのお祝い：${s.clearWord}」とあなたに話しかけるよう案内されています。`,
`プレイヤーが「ゲームのお祝い：${s.clearWord}」と言ったら（キーワードだけを言った場合も）、それがお祝いの合図です。celebrate ツール（curl の場合は POST /ai/celebrate に {"word":"${s.clearWord}","text":"お祝いの言葉"}）でお祝いを届けてください。お祝いは一度だけ届けられます。`,
`POST で送れない環境では、この brief と同じサーバーの ${celebrateGetUrl} を web で開くことでも、お祝いを届けられます。`
);
}
}
return lines.join("\n");
}

export const mission2 = {
id: "m2",
no: 2,
title: "写真コンテストの鑑定",
goal: "審査を始められるよう、応募フォルダを精査して本物の応募作品を特定すること。",
introText: M2.intro,
createState: createMission2State,
guiView,
applyAction,
applyCelebrate,
buildBrief,
isCleared: (s) => s.reported,
};
