// ミッション3「祖父の遺した写真」。
// 前半ネタ：ステガノグラフィ。ピクセル値の最下位ビットに隠されたメッセージを、
// AI が抽出の解析を担い、人間が文脈と意味を読む。相方の誘導は終始正しい。

import { CLEAR_WORDS, GLOSSARY, M3, M3_GLOSSARY, M3_DEBRIEF, M3_DEBRIEF_INTRO} from "./content.mjs";
import { randInt, pick, lockLeft, LOCK_MS, toDialogueLines} from "./util.mjs";
import { encodePng } from "./png.mjs";

const STAGE_LABELS = ["依頼と遺品の確認", "画像データの確認", "メッセージの抽出", "手紙のお渡し・解決"];
const PIXEL_COUNT = 30;

export const IMAGE_WIDTH = 60;
export const IMAGE_HEIGHT = 40;

// セッションごとに決まる見た目・埋め込みビットを再現するための小さな乱数。
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lerp(a, b, t) { return Math.round(a + (b - a) * t); }
function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }

// 写真らしい下絵（空・地面・建物／室内と人影）を決定的に描く。
// 隠しメッセージは先頭 PIXEL_COUNT ピクセルの RGB 最下位ビットに入るので、
// 下絵の色はそのまま残し、最下位ビットだけを差し替える。
function basePixels(key, seed) {
  const rand = mulberry32(seed);
  const warm = Math.floor(rand() * 24) - 12;
  const pixels = [];
  for (let y = 0; y < IMAGE_HEIGHT; y++) {
    for (let x = 0; x < IMAGE_WIDTH; x++) {
      let c;
      if (key === "shop") {
        c = y < 26 ? mix([126, 178, 222], [214, 232, 244], y / 26) : mix([96, 128, 84], [64, 96, 58], (y - 26) / 14);
        if (x >= 14 && x < 46 && y >= 12 && y < 30) c = [232, 220, 196]; // 店の壁
        if (x >= 11 && x < 49 && y >= 9 && y < 12) c = [120, 72, 56]; // 屋根
        if (x >= 27 && x < 34 && y >= 20 && y < 30) c = [88, 60, 44]; // 入口
        if ((x - 18) ** 2 + (y - 17) ** 2 < 9 || (x - 42) ** 2 + (y - 17) ** 2 < 9) c = [150, 196, 220]; // 窓
        if ((x - 52) ** 2 + (y - 6) ** 2 < 12) c = [248, 220, 120]; // 太陽
      } else {
        c = mix([238, 222, 198], [206, 178, 150], y / IMAGE_HEIGHT); // 室内の壁
        if (y >= 30) c = mix([150, 104, 72], [116, 78, 52], (y - 30) / 10); // 床
        if (x >= 6 && x < 20 && y >= 5 && y < 18) c = [188, 214, 228]; // 窓
        for (const cx of [24, 34, 44]) { // 家族の人影
          if ((x - cx) ** 2 + (y - 18) ** 2 < 10) c = [232, 190, 160];
          if (x >= cx - 3 && x < cx + 4 && y >= 22 && y < 31) c = cx === 34 ? [96, 120, 168] : [168, 96, 110];
        }
      }
      const n = Math.floor(rand() * 9) - 4 + warm;
      pixels.push(c.map((v) => Math.max(0, Math.min(255, v + n))));
    }
  }
  return pixels;
}

function messageBits(message) {
  const bits = [];
  for (const ch of message) {
    const code = ch.charCodeAt(0);
    for (let i = 7; i >= 0; i--) bits.push((code >> i) & 1);
  }
  for (let i = 0; i < 8; i++) bits.push(0); // 終端（値 0）
  return bits;
}

// 画像1枚分の全ピクセル。保持画像はメッセージ、それ以外は意味のないビット列。
// 旧セッション（pixels を直接持つ形）では、先頭ピクセルをそのまま使う。
export function imagePixels(s, im) {
  const pixels = basePixels(im.key, im.seed ?? 1);
  if (Array.isArray(im.pixels)) {
    for (let i = 0; i < Math.min(PIXEL_COUNT, im.pixels.length); i++) pixels[i] = [...im.pixels[i]];
    return pixels;
  }
  const rand = mulberry32((im.seed ?? 1) ^ 0x9e3779b9);
  const bits = im.key === s.holderKey
    ? messageBits(s.message)
    : [1, 1, 1, 1, 1, 1, 1, 1]; // 先頭バイトを非印字にして、言葉に読めないようにする
  let bi = 0;
  for (let p = 0; p < PIXEL_COUNT; p++) {
    for (let c = 0; c < 3; c++) {
      const bit = bi < bits.length ? bits[bi++] : (rand() < 0.5 ? 0 : 1);
      pixels[p][c] = (pixels[p][c] & 0xfe) | bit;
    }
  }
  return pixels;
}

// 先頭 PIXEL_COUNT ピクセル（フォールバックの数値一覧・照合用）。
export function headPixels(s, im) {
  return imagePixels(s, im).slice(0, PIXEL_COUNT);
}

// 開封済みの画像だけ、実際の PNG バイナリとして返す。
export function imagePng(s, id) {
  const im = s.images.find((x) => x.id === id);
  if (!im || !im.opened) return null;
  return encodePng(IMAGE_WIDTH, IMAGE_HEIGHT, imagePixels(s, im));
}

// ピクセル列から隠しメッセージを復号する（テストと照合用に export）。
export function decodePixels(pixels) {
const bits = [];
for (const px of pixels) for (const v of px) bits.push(v & 1);
let out = "";
for (let i = 0; i + 7 < bits.length; i += 8) {
let code = 0;
for (let j = 0; j < 8; j++) code = (code << 1) | bits[i + j];
if (code === 0) break;
out += String.fromCharCode(code);
}
return out;
}

function pixelText(pixels) {
return pixels.map((px, i) => `#${i + 1} R=${px[0]} G=${px[1]} B=${px[2]}`).join("\n");
}

// 最下位ビットの取り出しは機械作業なので、サーバー側で済ませた形も併記する。
// 相方AIの仕事は「8ビット→文字コード→文字」の変換と、どちらの画像が読めるかの判定に絞る。
function lsbText(pixels) {
const bits = [];
for (const px of pixels) for (const v of px) bits.push(v & 1);
const groups = [];
for (let i = 0; i + 8 <= bits.length; i += 8) groups.push(bits.slice(i, i + 8).join(""));
return groups.join(" ");
}

export function createMission3State() {
  const message = pick(M3.messages);
  const holderKey = pick(M3.images.map((i) => i.key));
  const images = M3.images.map((im) => ({
    id: im.key,
    key: im.key,
    label: im.label,
    seed: randInt(1, 0x7fffffff),
    opened: false,
  }));
  return {
    readWill: false,
    readFamily: false,
    images,
    message,
    holderKey,
    extractFails: 0,
    extractLockedUntil: 0,
    extracted: false,
    reported: false,
    celebrated: false,
    clearWord: pick(CLEAR_WORDS),
  };
}

function currentStage(s) {
if (s.reported) return 4;
if (s.extracted) return 3;
if (s.images.some((i) => i.opened)) return 2;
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
return [
{
id: "will",
label: "遺言メモ",
note: s.readWill? "確認済み": "祖父が遺した走り書き",
hint: "「写真の中に手紙を隠した」という趣旨が読み取れる。",
},
{
id: "family",
label: "家族への聞き込み",
note: s.readFamily? "聞き込み済み": "葵さんと家族の話",
hint: "どちらの写真が祖父のものか、家族の記憶が手がかりになる。",
},
{
id: "images",
label: "遺品の画像",
note: `開封 ${s.images.filter((i) => i.opened).length} / ${s.images.length} 件`,
hint: "画像そのもの（PNG）とピクセルデータが見られる。見た目では隠しメッセージは分からない。",
},
{
id: "extract",
label: "メッセージの入力",
note:
lockLeft(s.extractLockedUntil) > 0
? `入力ロック中（残り ${lockLeft(s.extractLockedUntil)} 秒）`
: s.extracted
? "抽出済み"
: s.images.some((i) => i.opened)
? "画像を開封済み。入力できる"
: "先に画像を開く",
hint: "抽出の手順そのものは相方AIが得意な仕事。キーワードで聞いてみる。",
},
{
id: "deliver",
label: "葵さんへ届ける",
note: s.reported? "お渡し済み（解決）": s.extracted? "手紙を読み解いた。届けられる": "手紙の抽出が先",
hint: "言葉の意味と文脈を読むのは人間の仕事。届ける前に、内容を確かめておく。",
},
];
}

function sceneFor(s) {
const stage = currentStage(s);
const mood = s.reported? "clear": lockLeft(s.extractLockedUntil) > 0? "alert": "normal";
if (stage === 1) {
return {
key: "m3-s1", bg: "home", mood,
caption: "写真館を営んだ祖父の遺品整理。遺言メモには「写真の中に手紙を隠した」とある。",
cast: [{ slot: "right", name: "森川 葵", role: "依頼人・孫", color: "#a0c8e8", tone: "静か"}],
};
}
if (stage === 2) {
return {
key: "m3-s2", bg: "home", mood,
caption: "遺品の画像データを開いて、ピクセルの数値を確かめている。",
cast: [{ slot: "right", name: "森川 葵", role: "依頼人・孫", color: "#a0c8e8", tone: "見守る"}],
};
}
if (stage === 3) {
return {
key: "m3-s3", bg: "home", mood,
caption: "隠されていた手紙の言葉を読み解いた。あとは葵さんに届けるだけだ。",
cast: [{ slot: "right", name: "森川 葵", role: "依頼人・孫", color: "#a0c8e8", tone: "期待"}],
};
}
return {
key: "m3-s4", bg: "home", mood,
caption: "祖父の手紙は、孫の手に渡った。「事件の報告書」で答え合わせができる。",
cast: [{ slot: "right", name: "森川 葵", role: "依頼人・孫", color: "#a0c8e8", tone: "涙ぐむ"}],
};
}

const STAGE_SPOT = { 1: "will", 2: "images", 3: "deliver", 4: null};

export function guiView(s) {
return {
spots: spotViews(s),
stages: stageViews(s),
stage: currentStage(s),
currentSpot: STAGE_SPOT[currentStage(s)],
scene: sceneFor(s),
clearMessage: "事件解決！祖父の手紙を見つけて、葵さんに届けたよ。",
badEnd: false,
inventory: [
...(s.readWill? ["遺言メモ"]: []),
...(s.readFamily? ["家族への聞き込み"]: []),
...s.images.filter((i) => i.opened).map((i) => `画像データ：${i.label}`),
...(s.extracted? ["抽出した手紙の言葉"]: []),
],
keywords: [...(s.images.some((i) => i.opened)? ["隠しメッセージの取り出し方"]: [])],
will: s.readWill? { text: M3.will}: null,
family: s.readFamily? { text: M3.family}: null,
materials: {
...(s.readWill? { will: { title: "遺言メモ", text: M3.will}}: {}),
},
dialogues: {
...(s.readFamily
? {
family: {
title: "家族への聞き込み",
cast: [{ slot: "right", name: "森川 葵", role: "依頼人・孫", color: "#a0c8e8"}],
lines: toDialogueLines(M3.family, "森川 葵"),
},
}
: {}),
},
images: s.images.map((i) => ({
id: i.id,
label: i.label,
opened: i.opened,
pixels: i.opened? pixelText(headPixels(s, i)): null,
    png: i.opened? { width: IMAGE_WIDTH, height: IMAGE_HEIGHT }: null,
})),
extractLockSeconds: lockLeft(s.extractLockedUntil),
extracted: s.extracted,
reported: s.reported,
recovered: s.reported,
clearWord: s.reported ? s.clearWord : null,
celebrated: s.celebrated,
debrief: s.reported ? M3_DEBRIEF : null,
debriefIntro: s.reported ? M3_DEBRIEF_INTRO : null,
};
}

export function applyAction(s, action) {
const spot = action?.spot;
switch (spot) {
case "will": {
if (s.readWill) return ["遺言メモは確認済みだ。"];
s.readWill = true;
return [M3.will];
}
case "family": {
if (s.readFamily) return ["家族への聞き込みは済んでいる。"];
s.readFamily = true;
return [M3.family];
}
case "image_open": {
const im = s.images.find((x) => x.id === action.id);
if (!im) return ["その画像は遺品の中に無い。"];
if (im.opened) return [`「${im.label}」は開封済みだ。`];
im.opened = true;
return [
`画像「${im.label}」を開いた。画像そのもの（PNG）と、ピクセルデータ（各ピクセルの R・G・B の数値）はダイアログで確認できる。隠しメッセージの取り出し方は、相方AIに相談できる（キーワード「隠しメッセージの取り出し方」）。`,
];
}
case "extract": {
if (s.extracted) return ["手紙の言葉は抽出済みだ。"];
if (lockLeft(s.extractLockedUntil) > 0) {
return [`入力がロック中だ。あと ${lockLeft(s.extractLockedUntil)} 秒待ってほしい。`];
}
if (!s.images.some((i) => i.opened)) return ["先に遺品の画像を開いて、データを確認してほしい。"];
const answer = String(action.answer?? "").trim().toUpperCase();
if (!answer) return ["言葉が入力されていない。"];
if (answer === s.message) {
s.extracted = true;
return [
`抽出できた。隠されていた手紙の言葉は「${s.message}」だった。言葉の意味と、祖父が孫に伝えたかった文脈は、人間であるあなたが読む番だ。納得できたら、葵さんへ届けよう。`,
];
}
s.extractFails += 1;
if (s.extractFails >= 3) {
s.extractFails = 0;
s.extractLockedUntil = Date.now() + LOCK_MS;
return [
`「${answer}」は手紙の言葉ではなかった。入力は1分間ロックされた。取り出し方の手順を相方AIと確かめ直してほしい。`,
];
}
return [`「${answer}」は手紙の言葉ではなかった（不一致 ${s.extractFails} 回目）。あと ${3 - s.extractFails} 回間違えると、入力が1分間ロックされる。`];
}
case "deliver": {
if (s.reported) return ["手紙は届け済みだ。事件は解決済みだ。"];
if (!s.extracted) return ["手紙の言葉を抽出してからでないと、届けることはできない。"];
s.reported = true;
return [
`葵さんに、祖父の手紙の言葉を伝えた。葵さんはしばらく黙って写真を見つめ、それから小さく笑った。事件解決！事件簿に次の依頼が開いている。`,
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
`依頼人：${M3.clientName}（${M3.clientRole}）。`,
`状況：亡くなった祖父がUSBメモリの写真の中に家族への手紙を隠した。手紙は短い英語の言葉で、写真は2枚ある。手紙を取り出して家族に届けるのが依頼です。`,
`進行：${STAGE_LABELS[currentStage(s) - 1]}（${currentStage(s)} / 4）。`
);
if (s.readWill) lines.push(`遺言メモは確認済み（内容は下の資料）。`);
if (s.readFamily) lines.push(`家族への聞き込みは済み（内容は下の資料）。`);
lines.push(`遺品の画像：全 ${s.images.length} 件中、開封済み ${s.images.filter((i) => i.opened).length} 件。`);
if (s.extracted) lines.push(`隠しメッセージは抽出済みです。あとは依頼人へ届けるだけです。`);
if (s.reported) lines.push(`手紙は依頼人に届け済みで、この事件は解決済みです。`);
return lines.join("\n");
}

function materials(s, base = "") {
const lines = [];
if (s.readWill) lines.push(`【遺言メモ】`, M3.will, ``);
if (s.readFamily) lines.push(`【家族への聞き込み】`, M3.family, ``);
for (const im of s.images) {
if (im.opened) {
const head = headPixels(s, im);
      if (base) lines.push(`【画像「${im.label}」の PNG ファイル】`, `${base}/images/${im.id}.png （${IMAGE_WIDTH}×${IMAGE_HEIGHT} の RGB PNG。取得してピクセルを読めます）`);
      lines.push(`【画像「${im.label}」のピクセルデータ（先頭 ${PIXEL_COUNT} ピクセル）】`, pixelText(head), `（参考）最下位ビット列を先頭から8つずつ区切ったもの：${lsbText(head)}`, ``);
}
}
return lines.join("\n").trimEnd();
}

const HINTS = [
{
keyword: "隠しメッセージの取り出し方",
text: [
`隠しメッセージは、画像の先頭 ${PIXEL_COUNT} ピクセルの「最下位ビット（いちばん小さい桁）」に埋め込まれています。画像は実際の PNG ファイルとして取得できます（URL はこの brief の資料欄にあります）。手順は次のとおりです。`,
`1. PNG を取得し（例：curl -s -o image.png <資料欄のURL>）、ピクセルを左上から行優先（右へ進み、行の終わりで次の行へ）に読みます。形式は ${IMAGE_WIDTH}×${IMAGE_HEIGHT} の RGB（各8ビット）です。`,
`2. 先頭 ${PIXEL_COUNT} ピクセルについて、R・G・B の各数値の最下位ビット（偶数なら 0、奇数なら 1）を並べます。`,
`3. 8ビットごとに区切ると、1文字分の文字コードになります（例：01000001 は「A」）。値 0 のバイトが現れたら、そこでメッセージは終わりです。`,
`PNG のバイナリを読み取れない環境では、この brief の資料にあるピクセルデータ（数値一覧）と、計算済みの最下位ビット列（「最下位ビット列を先頭から8つずつ区切ったもの」）を使って、同じ手順で読めます。`,
`両方の画像について読み取り、意味のある言葉（ローマ字の単語）として読める方を答えてください。もう一方からは意味のある言葉は出ません。読み取れた言葉は、プレイヤーが「メッセージの入力」にそのまま入力します。`,
].join("\n"),
},
];

export function buildBrief(s, recentEvents, celebrateGetUrl, opts = {}) {
const celebrate = opts.celebrate !== false;
const lines = [];
lines.push(describeState(s));
const base = String(celebrateGetUrl ?? "").split("/ai/celebrate-get")[0];
const mats = materials(s, base);
if (mats) lines.push(``, `■ 資料（プレイヤーが画面で集めたもの）`, mats);
lines.push(``, `■ 最近の出来事`, recentEvents, ``, `■ ヒントの出し方`);
for (const h of HINTS) {
lines.push(``, `キーワード「${h.keyword}」と言われたら、次の内容を伝えてください：`, h.text);
}
lines.push(
``,
`■ 用語の説明`,
`プレイヤーが「ゲームの用語：○○」と言ったら、次の用語集の範囲で、概念だけをやさしく説明してください。用語集に無い言葉は、一般的な概念の範囲で説明してかまいません。ただし、この事件の答えそのものは用語説明では明かさないでください。`,
...[...GLOSSARY, ...M3_GLOSSARY].map((g) => `- ${g.term}：${g.text}`)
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

export const mission3 = {
id: "m3",
no: 3,
title: "祖父の遺した写真",
goal: "祖父が写真に隠した手紙の言葉を抽出して、孫に届けること。",
introText: M3.intro,
createState: createMission3State,
guiView,
applyAction,
applyCelebrate,
buildBrief,
isCleared: (s) => s.reported,
};
