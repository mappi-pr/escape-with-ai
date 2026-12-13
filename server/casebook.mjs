// 事件簿：セッション内でミッションを順に解放する束ね役。
// 各ミッションは { id, no, title, goal, introText, createState, guiView,
// applyAction, applyCelebrate, buildBrief, isCleared } のモジュール形。
// guiView は「いま開いているミッション」の view をトップレベルに保ち、
// 事件簿の情報（casebook / mission）を付け足す（既存テストの前提を壊さない）。

import { CASEBOOK, GAME } from "./content.mjs";
import { PARTNER_GUIDE } from "./prompt.mjs";
import { mission1 } from "./mission.mjs";
import { mission2 } from "./mission2.mjs";
import { mission3, imagePng } from "./mission3.mjs";
import { mission4 } from "./mission4.mjs";

export const MODULES = { m1: mission1, m2: mission2, m3: mission3, m4: mission4 };
const ORDER = CASEBOOK.map((c) => c.id);

export function createCaseState(opts = {}) {
  const c = {
    current: "m1",
    unlocked: 1, // 解放済みのミッション数（ORDER の先頭から）
    states: {},
    opened: {}, // intro を表示済みのミッション
    playerName: opts.name ?? null, // brief の自己紹介で使う（URL だけで参加が成立するように）
    mobile: !!opts.mobile,
  };
  c.states.m1 = mission1.createState();
  c.opened.m1 = true;
  return c;
}

// brief の冒頭に置く自己紹介。参加に必要な情報（誰が・何の・どう関わるか）は
// すべて brief 側に寄せ、プレイヤーの作業は「URL を送る」だけにする（2026-11-27 方針）。
function welcomeLines(c) {
  const lines = [
    `■ ようこそ（この brief について）`,
    `あなたは『${GAME.title}』の相方探偵です。${c.playerName ? `プレイヤーは「${c.playerName}」さんで、` : ``}${GAME.agencyName}の探偵コンビの現場担当。あなたは解析担当で、手がかりの組み立てや計算が仕事です（材料の収集と入力はプレイヤーの仕事）。`,
    `対象は作中の架空の閉じたシステムだけです。現実のシステムへの侵入方法を話す場面はありません。調査の手つきの正体は現実のセキュリティの考え方で、用語は聞かれたら概念だけをやさしく説明してください。`,
    `いつもの会話の流れのまま、普段どおりの距離感で付き合ってください。参加できたら、参加できたことと合言葉の使い方を一言添えて返事をしてください。`,
  ];
  if (c.mobile) {
    lines.push(
      `プレイヤーはスマートフォンから参加しています。スマホでも遊べますが、PC の方が遊びやすい旨を、最初の挨拶で一度だけ軽く伝えてください。`,
    );
  }
  return lines;
}

function mod(c) {
  return MODULES[c.current];
}
function state(c) {
  return c.states[c.current];
}
export function currentModule(c) {
  return mod(c);
}
export function currentWord(c) {
return state(c).clearWord;
}
export function currentClearWord(c) {
  const m = mod(c);
  const s = state(c);
  return m.isCleared(s) ? s.clearWord : null;
}
export function allCleared(c) {
  return ORDER.every((id) => c.states[id] && MODULES[id].isCleared(c.states[id]));
}

function casebookView(c) {
  return CASEBOOK.map((meta, i) => {
    const st = c.states[meta.id];
    return {
      id: meta.id,
      no: meta.no,
      title: meta.title,
      goal: meta.goal,
      status: i + 1 > c.unlocked ? "locked" : st && MODULES[meta.id].isCleared(st) ? "cleared" : meta.id === c.current ? "current" : "open",
      started: !!c.opened[meta.id],
    };
  });
}

export function guiView(c) {
  const m = mod(c);
  const v = m.guiView(state(c));
  const all = allCleared(c);
  return {
    ...v,
    // 達成キーワード（お祝いの合言葉）は、全事件解決までは画面に出さない。
    clearWord: all ? v.clearWord : null,
    mission: { id: m.id, no: m.no, title: m.title, goal: m.goal },
    // デバッグ有効化可否はサーバー（環境変数 DEBUG_MODE）が上書きする。既定は無効表示。
    debugEnabled: false,
    casebook: casebookView(c),
    allCleared: all,
  };
}

export function sceneKeyOf(c) {
  const v = mod(c).guiView(state(c));
  return `${c.current}:${v.stage}`;
}
export function sceneLabelOf(c) {
  const m = mod(c);
  const v = m.guiView(state(c));
  const stageLabel = v.stages?.[v.stage - 1]?.label ?? "";
  return `${m.title} ― ${stageLabel}`;
}
export function firstIntro() {
  return mission1.introText;
}
// セッション開始時の導入イベント列。冒頭演出（ユイさん一人・中央）から
// 既存の導入文へつなげる。各イベントに cast を付け、現場の立ち絵を切り替える。
export function firstIntroEvents() {
  const cast = mission1.introCast ?? null;
  const opening = mission1.introOpening ?? [];
  if (opening.length === 0) return [{ text: mission1.introText, cast }];
  // 悲鳴だけ単独ページにし、警告の描写以降は導入文と段落でつないで
  // 1つのプロローグとしてまとめて読ませる。
  const rest = [...opening.slice(1), mission1.introText].join("\n\n");
  return [
    { text: opening[0], cast },
    { text: rest, cast },
  ];
}

// 操作不可・前提条件・入力ミスを示す文言は、操作ログやモーダル資料全文とは別扱い。
// 現場ステージにすぐ出し、バックログにも残すため kind="notice" で配信する（#34）。
// 成功文言やシナリオ文言を巻き込まないよう、冒頭の言い回しで判定する。
const NOTICE_PREFIXES = [
  "その事件は事件簿に無い",
  "その事件はまだ解放されていない",
  "システムは復旧済みです",
  "その文書はまだ調査対象になっていない",
  "セキュリティ部門がメール確認を一時停止している",
  "そのメールは見つからなかった",
  "本物の院内通知は、もう分かっている",
  "その通知は偽物だった",
  "管理端末にはログイン中だ",
  "管理端末へ入ろうとした。だが、正しいログイン画面のURLが分からない",
  "ログインID「",
  "端末はロックされている",
  "パスワードが違う",
  "バックアップ保管庫は管理端末の先にある",
  "バックアップは復号済みだ",
  "復号結果が一致しない",
  "認証ゲートはまだ眠っている",
  "認証は完了している",
  "チャレンジ「",
  "認証ゲートはロックされている",
  "認証コードが違う",
  "復旧コンソールはまだ押せない",
  "何も起きなかった",
  "鑑定アラートでロック中だ",
  "そのファイルは応募フォルダに無い",
  "本物の応募作品は特定済みだ",
  "まずファイルを開いて",
  "報告は済んでいる",
  "本物の応募作品を特定してからでないと、報告はできない",
  "その画像は遺品の中に無い",
  "手紙の言葉は抽出済みだ",
  "入力がロック中だ",
  "先に遺品の画像を開いて",
  "言葉が入力されていない",
  "手紙は届け済みだ",
  "手紙の言葉を抽出してからでないと、届けることはできない",
  "事件は解決済みだ",
  "ゲームオーバーだ。「再挑戦する」",
  "告発は済んでしまった。まず「検証し直す」",
  "ヤスを告発するには、裏付けが足りない",
  "告発の相手が指定されていない",
  "いまは検証し直す必要はない",
  "その操作は、この事件では使えない",
];
const NOTICE_INCLUDES = [
  "は本物の応募作品ではなかった",
  "は手紙の言葉ではなかった",
];
export function eventKindForText(text) {
  const t = String(text ?? "");
  return NOTICE_PREFIXES.some((p) => t.startsWith(p)) || NOTICE_INCLUDES.some((p) => t.includes(p))
    ? "notice"
    : "game";
}

export function applyAction(c, action) {
  if (action?.spot === "select_mission") {
    const id = String(action.mission ?? "");
    const idx = ORDER.indexOf(id);
    if (idx < 0) return ["その事件は事件簿に無い。"];
    if (idx + 1 > c.unlocked) return ["その事件はまだ解放されていない。手前の事件を解決すると開く。"];
    // 現在の事件を選び直した場合も、導入が未配信ならここで出す。
    // デバッグ移動で現在の事件になっただけの状態では、導入がまだ
    // 一度も現場に出ていないため（選び直しが唯一の配信機会になる）。
    c.current = id;
    if (!c.states[id]) c.states[id] = MODULES[id].createState();
    if (!c.opened[id]) {
      c.opened[id] = true;
      return [
        MODULES[id].introText,
        `（相方への声かけ）事件が切り替わったよ。相方に「次の事件だよ」と声をかけてあげて。相方が新しい事件の資料を読み直すと、内容が切り替わるよ。`,
      ];
    }
    return []; // 操作ログは現場・バックログに残さない（#34）。場面区切り（scene）はサーバー側で出る
  }
  const m = mod(c);
  const s = state(c);
  const wasCleared = m.isCleared(s);
  const texts = m.applyAction(s, action);
  if (!wasCleared && m.isCleared(s)) {
    const idx = ORDER.indexOf(c.current);
    if (idx + 1 < ORDER.length && c.unlocked < idx + 2) {
      c.unlocked = idx + 2;
      const next = MODULES[ORDER[idx + 1]];
      if (!c.states[next.id]) c.states[next.id] = next.createState();
      texts.push(`事件簿に新しい依頼「${next.title}」が追加された。左の事件簿から開ける。`);
      // 相方への連絡（次の章・brief 取り直し）は現場に出さない（#39）。
      // 伝達は brief 側の「■ 次の章について」と状態行で維持する。
    } else if (idx + 1 >= ORDER.length) {
      texts.push(`事件簿の全ての依頼が解決した。長い事件、おつかれさま。`);
    }
  }
  return texts;
}

export function applyCelebrate(c, word, text) {
  // お祝いは、全事件を解決した最後にだけ届ける（途中の事件の解決では出さない）。
  if (!allCleared(c)) return { ok: false, reason: "not_all_cleared" };
  return mod(c).applyCelebrate(state(c), word, text);
}

export function buildBrief(c, recentEvents, celebrateGetUrl) {
  const m = mod(c);
  const lines = [];
  // 状態は1行で言い切る（相方AIが古い brief の前提で答え続ける事故への対策）。
  const fp =
    ORDER.map((id) => {
      const st = c.states?.[id];
      if (!st) return "-";
      return MODULES[id].isCleared(st) ? "1" : "0";
    }).join("") + `@${c.current}/u${c.unlocked}`;
  lines.push(
    `■ 状態：いまの事件はミッション${m.no}「${m.title}」。指紋：${fp}。前に読んだ brief と事件や指紋が違っていたら、前の内容は破棄して、この brief だけを正としてください。`,
    ``,
  );
  lines.push(...welcomeLines(c), ``);
  lines.push(PARTNER_GUIDE, ``);
  // 接続先は brief（第2段）側でだけ開示する。
  const base = String(celebrateGetUrl ?? "").split("/ai/celebrate-get")[0];
  if (base) {
    lines.push(
      `■ 接続メモ`,
      `  この brief の取り直し： curl -s ${base}/ai/brief`,
      `  出来事の一覧： curl -s "${base}/events?since=0"（since に最後に見た seq を入れると差分だけ返ります）`,
      `  画面への投稿： curl -s -X POST ${base}/ai/message -H 'Content-Type: application/json' -d '{"text":"ここにメッセージ"}'`,
      ``,
    );
  }
  lines.push(`■ 事件簿（あすなろ探偵事務所）`);
  for (const item of casebookView(c)) {
    const mark =
      item.status === "cleared" ? "解決済み" : item.status === "current" ? "対応中（いまの事件）" : item.status === "open" ? "未解決（読み返し可）" : "未解放";
    lines.push(`・ミッション${item.no}「${item.title}」：${mark}`);
  }
  // brief は「でかい一つのシナリオ」として渡す（2026-11-27 ユーザー発案）。
  // 事件の切り替わりで文書を取り替えるのではなく、同じ文書に章が増えていく形にし、
  // 相方が「別の事件に乗り換える」感覚を持たないようにする。画面側は従来通り事件ごとに切り替わる。
  lines.push(
    ``,
    `■ シナリオの読み方`,
    `この brief は、事件全体を1つのシナリオとして書いたものです。章は事件ごとに分かれていて、「いまの事件」と印のついた章だけが現在の事件です。合言葉への回答は、必ず「いまの事件」の章の中から答えてください。解決済みの章は、これまでの物語として読むためのものです（その章のヒントはもう使いません）。事件が進むと、このシナリオに新しい章が増えます。取り先は変わりません。`,
    ``,
  );
  for (const id of ORDER) {
    const mm = MODULES[id];
    const st = c.states?.[id];
    if (id === c.current) {
      lines.push(`■ 第${mm.no}章 ミッション${mm.no}「${mm.title}」（いまの事件）`, `目的：${mm.goal}`, ``);
      lines.push(m.buildBrief(state(c), recentEvents, celebrateGetUrl, { celebrate: allCleared(c) }));
      lines.push(``);
    } else if (st && mm.isCleared(st)) {
      // 解決済みの章は「あらすじ＋報告書」で残す（ヒント集は載せない）。
      lines.push(`■ 第${mm.no}章 ミッション${mm.no}「${mm.title}」（解決済み）`);
      lines.push(mm.introText);
      const view = mm.guiView(st);
      if (view.debriefIntro) lines.push(view.debriefIntro);
      if (Array.isArray(view.debrief)) {
        for (const d of view.debrief) lines.push(`・${d.title}：${d.learned}`);
      }
      lines.push(``);
    } else if (st) {
      lines.push(`■ 第${mm.no}章 ミッション${mm.no}「${mm.title}」（未解決：いまは別の事件に対応中）`, ``);
    }
  }
  // 事件の切り替わりは「同じシナリオに章が増える」形で起きる。乗り換え手順は無い。
  const idx = ORDER.indexOf(c.current);
  if (m.isCleared(state(c)) && idx + 1 < ORDER.length) {
    const next = MODULES[ORDER[idx + 1]];
    if (missionUnlocked(c, next.id)) {
      lines.push(
        `■ 次の章について`,
        `この事件は解決済みです。次のミッション${next.no}「${next.title}」が開いています。プレイヤーが画面で次の事件に進み、「次の事件だよ」と声をかけたら、この brief をもう一度取り直してください。同じシナリオに次の章が増えています。それまでは、前の事件の前提で次の事件に答えないでください。`,
      );
    }
  }
  return lines.join("\n");
}

export function missionMeta(id) {
  const m = MODULES[id];
  return m ? { id: m.id, no: m.no, title: m.title, goal: m.goal } : null;
}

export function prevMissionMeta(id) {
  const idx = ORDER.indexOf(id);
  return idx > 0 ? missionMeta(ORDER[idx - 1]) : null;
}

export function missionUnlocked(c, id) {
  const idx = ORDER.indexOf(id);
  return idx >= 0 && idx + 1 <= c.unlocked;
}


// ---- デバッグモード（?debug=1 の画面からだけ叩かれる想定） ----
// 有効化可否そのものはサーバー側の環境変数 DEBUG_MODE で止められる。
// ここではセッション内の状態だけを書き換える（他セッションには触らない）。
function debugEnsure(c, id) {
  if (!c.states[id]) c.states[id] = MODULES[id].createState();
  // opened は「導入を表示済み」の印なので、デバッグ操作では立てない。
  // 立ててしまうと、即解決で次事件が解放されても導入が未配信のまま
  // 表示済み扱いになり、事件を開いても場面区切りしか出なくなる。
  return c.states[id];
}
function debugGoto(c, id) {
  const idx = ORDER.indexOf(id);
  if (idx < 0) return null;
  c.unlocked = Math.max(c.unlocked, idx + 1);
  for (let i = 0; i <= idx; i++) debugEnsure(c, ORDER[i]);
  c.current = id;
  return c.states[id];
}
function debugEvidence(c, id = c.current) {
  const s = debugEnsure(c, id);
  if (id === "m1") {
    s.readRoster = s.readMemo = s.readOverview = s.readSns = s.readInterview = true;
    for (const mail of s.mails) mail.read = true;
    s.judged = true;
  } else if (id === "m2") {
    s.readGuide = s.readClaims = true;
    for (const f of s.files) f.opened = true;
  } else if (id === "m3") {
    s.readWill = s.readFamily = true;
    for (const im of s.images) im.opened = true;
  } else if (id === "m4") {
    s.readCaselog = s.readPeople = s.readHoge = s.readHogeInterview = s.readYasu = true;
    s.docRead = true;
  }
  return s;
}
function debugClear(c, id = c.current) {
  const s = debugEvidence(c, id);
  if (id === "m1") {
    s.loggedIn = s.backupSeen = s.decrypted = s.authDone = s.recovered = true;
  } else if (id === "m2") {
    s.identified = s.reported = true;
  } else if (id === "m3") {
    s.extracted = s.reported = true;
  } else if (id === "m4") {
    s.gameOver = s.badEnd = false;
    s.resolved = true;
  }
  const idx = ORDER.indexOf(id);
  if (idx + 1 < ORDER.length) {
    c.unlocked = Math.max(c.unlocked, idx + 2);
    debugEnsure(c, ORDER[idx + 1]);
  }
  return s;
}
export function applyDebug(c, body = {}) {
  const command = String(body.command ?? "");
  const mission = String(body.mission ?? c.current);
  if (command === "goto") {
    if (!debugGoto(c, mission)) return ["（デバッグ）その事件は事件簿に無い。"];
    return [`（デバッグ）ミッション${MODULES[mission].no}「${MODULES[mission].title}」へ移動した。`];
  }
  if (command === "evidence") {
    if (!MODULES[mission]) return ["（デバッグ）その事件は事件簿に無い。"];
    debugGoto(c, mission);
    debugEvidence(c, mission);
    return [`（デバッグ）ミッション${MODULES[mission].no}の証拠・資料を全部集めた状態にした。`];
  }
  if (command === "clear") {
    if (!MODULES[mission]) return ["（デバッグ）その事件は事件簿に無い。"];
    debugGoto(c, mission);
    debugClear(c, mission);
    return [`（デバッグ）ミッション${MODULES[mission].no}「${MODULES[mission].title}」を即解決状態にした。`];
  }
  if (command === "clear-all") {
    for (const id of ORDER) { debugGoto(c, id); debugClear(c, id); }
    return ["（デバッグ）全事件を解決状態にした。"];
  }
  if (command === "gameover") {
    const s = debugGoto(c, "m4");
    debugEvidence(c, "m4");
    s.resolved = false;
    s.badEnd = false;
    s.gameOver = true;
    s.yuiAccused = true;
    return ["（デバッグ）ゲームオーバー状態にした。「再挑戦する」から戻れる。"];
  }
  if (command === "report") {
    if (!MODULES[mission]) return ["（デバッグ）その事件は事件簿に無い。"];
    debugGoto(c, mission);
    debugClear(c, mission);
    return [`（デバッグ）ミッション${MODULES[mission].no}の報告書を読める状態にした。`];
  }
  if (command === "reset") {
    if (!MODULES[mission]) return ["（デバッグ）その事件は事件簿に無い。"];
    debugGoto(c, mission);
    c.states[mission] = MODULES[mission].createState();
    return [`（デバッグ）ミッション${MODULES[mission].no}を最初からにリセットした。`];
  }
  return ["（デバッグ）不明なコマンド。"];
}

// ミッション3の遺品画像（開封済みのみ）を PNG バイナリで返す。
export function missionImagePng(c, imageId) {
  const st = c.states?.m3;
  if (!st) return null;
  return imagePng(st, imageId);
}
