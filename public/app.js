// あすなろ探偵事務所 フロントエンド
// 参加：3ステップ（名前を入れる → プロンプトをコピーしてAIに貼る → コンソールへ）。
// コンソール：システム一覧のタイルを操作し、状態とログはポーリング（3秒・1本化）で反映。
// キーワードはタップで「ゲームのヒント：○○」をコピーできる。

const $ = (id) => document.getElementById(id);

let sessionId = null;
let lastSeq = 0;
let pollTimer = null;
let prevNotes = {};
let latestState = null;
let selectedMailId = null;
let selectedFileId = null;
let selectedImageId = null;
// デバッグモードは ?debug=1 の時だけ。サーバー側で無効化（DEBUG_MODE=off）
// されている場合は state.debugEnabled が false になり、パネルは出ない。
const debugRequested = new URLSearchParams(location.search).get("debug") === "1";

function setStep(n, mode) {
  const el = $(`step${n}`);
  el.classList.remove("active", "locked", "done");
  el.classList.add(mode);
}

$("join-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("name-input").value.trim() || "プレイヤー";
  const errEl = $("join-error");
  errEl.hidden = true;
  try {
    const res = await fetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) throw new Error("create failed");
    const data = await res.json();
    sessionId = data.sessionId;
    history.replaceState(null, "", `?session=${sessionId}${debugRequested ? "&debug=1" : ""}`);
    $("prompt-text").value = data.joinPrompt;
    $("copy-btn").disabled = false;
    $("go-room-btn").disabled = false;
    setStep(1, "done");
    setStep(2, "active");
    $("step2").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch {
    errEl.textContent = "セッションの作成に失敗しました。通信環境を確認して、もう一度試してください。";
    errEl.hidden = false;
  }
});

$("copy-btn").addEventListener("click", async () => {
  const t = $("prompt-text");
  try {
    await navigator.clipboard.writeText(t.value);
  } catch {
    t.select();
    document.execCommand("copy");
  }
  $("copy-btn").textContent = "コピーしました";
  setStep(2, "done");
  setStep(3, "active");
  setTimeout(() => ($("copy-btn").textContent = "プロンプトをコピー"), 2500);
});

$("go-room-btn").addEventListener("click", () => {
  if (!sessionId) return;
  enterRoom();
});

function enterRoom() {
  $("view-join").hidden = true;
  // URLが #report なら報告書ページを直接開く（セッションは維持）
  if (location.hash === "#report") showReport();
  else showRoom();
  startPolling();
}

// 報告書は本編画面とは切り離した別ビュー（#report）。戻る導線つき。
function showReport() {
  $("view-room").hidden = true;
  $("view-report").hidden = false;
  document.body.classList.add("report-open");
  window.scrollTo(0, 0);
}
function showRoom() {
  $("view-report").hidden = true;
  $("view-room").hidden = false;
  document.body.classList.remove("report-open");
  window.scrollTo(0, 0);
}
$("report-btn").addEventListener("click", () => { location.hash = "report"; });

// Xシェアは完全クリア（全事件解決）した時だけ。投稿文はネタバレなしで、
// 投稿前にプレイヤーが編集できる。
const X_SHARE_TEXT = "いつものAIと一緒に、事件簿の依頼をすべて解決した！『あすなろ探偵事務所 〜いつものAIと〜』は、いつものAIと相談しながら推理する探偵ゲーム。 https://escape-with-ai.musehoshimiya.workers.dev/ #あすなろ探偵事務所";
$("x-share-btn").addEventListener("click", () => {
  if (!latestState?.allCleared) return;
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(X_SHARE_TEXT)}`, "_blank", "noopener");
});
$("report-btn-gameover").addEventListener("click", () => { location.hash = "report"; });
for (const b of document.querySelectorAll(".report-back")) {
  b.addEventListener("click", () => {
    history.pushState(null, "", location.pathname + location.search);
    showRoom();
  });
}
window.addEventListener("hashchange", () => {
  if (!sessionId || !$("view-join").hidden) return;
  if (location.hash === "#report") showReport();
  else showRoom();
});

// URL の ?session=<id> があれば、そのセッションに直接入る（リロードしても続きから遊べる）
(async () => {
  const sid = new URLSearchParams(location.search).get("session");
  if (!sid || !/^[a-f0-9]+$/.test(sid)) return;
  sessionId = sid;
  const state = await fetchState().catch(() => null);
  if (!state) {
    sessionId = null;
    return;
  }
  enterRoom();
})();

async function fetchState() {
  const res = await fetch(`/api/sessions/${sessionId}/state`);
  if (!res.ok) return null;
  return res.json();
}

// /poll が返した events 差分を現場・バックログへ取り込む。
function processEvents(data) {
  let newest = null;
  // 文言の文法は全種類共通：新文言はまず現場ステージに出し、同じ内容を
  // バックログ（読み直し）にも積む。バックログにだけ載って現場に出ない
  // 文言を作らない。
  // - 初回取得は過去分の一括再生なので通常は最新だけを現場に出すが、
  //   未読の導入文言（kind="intro"、各事件の最初）だけは例外で、
  //   現場の先頭に出して後続文言を順番待ちにする（読み切ると既読になる）。
  // - 同一バッチで複数届いた文言（場面区切り・導入・声かけ、解決文・
  //   次事件案内、ゲームオーバー文・相方の発言など）は、1件目で上書き
  //   せず順番待ちにして、全部を現場で読み切れるようにする。
  const initial = !stageHistoryLoaded;
  const freshIntro = initial
    ? data.events.find((ev) => ev.kind === "intro" && !introSeen(ev))
    : null;
  let stageShownInBatch = false;
  const initialEvents = [];
  for (const ev of data.events) {
    // ポーリングとアクション後の取得が重なると同じイベントが二重に届くため、seq で弾く
    if (ev.seq <= lastSeq) continue;
    lastSeq = ev.seq;
    const isNewest = ev === data.events[data.events.length - 1];
    if (initial) {
      // 復帰時の一括再生は全件をバックログへ積むだけにする。過去分を
      // そのまま現場の順番待ちへ入れると、リロードのたびに最初から
      // 全文言をページ送りし直すことになる（#41）。現場に出す文言は
      // ループ後に絞って決める。
      appendLog(ev, isNewest, false, { stage: false });
      initialEvents.push(ev);
    } else {
      // 相方発言の到着・操作不可案内・お祝いの効果音（初回一括再生では鳴らさない）
      if (ev.kind === "ai") window.GameSound?.play("partner");
      else if (ev.kind === "notice") window.GameSound?.play("wrong");
      else if (ev.kind === "celebration") window.GameSound?.play("evidence");
      stageBatchQueue = stageShownInBatch;
      appendLog(ev, isNewest, stageHistoryLoaded || stageShownInBatch);
      stageBatchQueue = false;
      stageShownInBatch = true;
    }
    newest = ev;
  }
  if (initial && initialEvents.length > 0) {
    const latest = initialEvents[initialEvents.length - 1];
    if (freshIntro) {
      // 未読の導入は現場の先頭に出す。導入とほぼ同時に届いた後続
      // （声かけ等）だけを順番待ちにし、進行済みの過去分は積まない。
      // 最新文言がその範囲に無ければ、導入の次に最新を出す。
      const followers = initialEvents.filter((ev) =>
        ev.seq > freshIntro.seq && ev.ts - freshIntro.ts <= 2000).slice(0, 5);
      const stageEvents = [freshIntro, ...followers];
      if (latest.seq > stageEvents[stageEvents.length - 1].seq) stageEvents.push(latest);
      loadStageMessage(stageEvents[0]);
      stageQueue.push(...stageEvents.slice(1));
      renderStageMessage();
    } else {
      // 通常の復帰は最新文言だけを現場に出す（過去分は読み直しで遡る）
      loadStageMessage(latest);
    }
  }
  stageHistoryLoaded = true;
  if (data.lastSeq > lastSeq) lastSeq = data.lastSeq;
  // 解決シナリオ等の文言を取り込んだ後で、帯を出してよいか判定する。
  // 初回の一括再生（リロード・セッション復帰）では演出なしで出す。
  maybeRevealBanner(!initial);
  return newest;
}

// 新しい文言はまずステージ（メインウィンドウ）に出し、同じ内容をバックログにも積む。
// ステージ側は最新の文言だけを表示する（エロゲーのメインウィンドウ方式）。
// 長い文言は文単位でページに分け、「▼ 次へ」で送って読む（入れ子スクロールは使わない）。
// 過去分は読み直し（バックログ）で遡る。
let stagePages = [];
let stagePageIdx = 0;
let stageMessageKind = "";
let stageQueue = [];
let stageBatchQueue = false;
let stageHistoryLoaded = false;
let stageCurrentEvent = null;
// 結末の帯（解決／ゲームオーバー／告発検証）は、現場のシナリオを
// 読み終わるまで出さない。読み切ったらスタンプ演出と共に出す（#42）。
let bannerHoldType = null; // 読み終わり待ちの帯
let bannerRevealedType = null; // 表示済みの帯
function stageReadingDone() {
  // 結末シナリオ（game / intro）を読み終わったかで判定する。
  // 相方発言（ai）・操作不可案内（notice）・場面区切り（scene）・
  // お祝い（celebration）はシナリオではないため、順番待ちに残っていても
  // 帯の表示を止めない。ゲームオーバー時はシナリオの後ろに相方の怒りが
  // 順番待ちに入り、さらに相方発言や案内が積み重なると、シナリオを
  // 読み切っても帯がいつまでも出なくなっていた（#47）。
  const blocking = (ev) => ev && !["ai", "notice", "scene", "celebration"].includes(ev.kind);
  if (stageQueue.some(blocking)) return false;
  if (blocking(stageCurrentEvent)) return stagePageIdx >= stagePages.length - 1;
  return true;
}
function maybeRevealBanner(animate = true, force = false) {
  // force はデバッグの即解決用（#58）。通常プレイはシナリオを読み終わるまで
  // 帯を伏せるが、デバッグ操作は状態確認が目的なので、未読文言が順番待ちに
  // 残っていてもクリアの帯をすぐ出す。既に表示済みの帯でもスタンプ演出を
  // 再生し直して、押した結果が分かるようにする。
  if (!stageHistoryLoaded) return;
  if (!bannerHoldType) {
    if (force && bannerRevealedType) {
      const el = $(`${bannerRevealedType}-banner`);
      el.hidden = false;
      if (animate) {
        window.GameSound?.play(
          bannerRevealedType === "recovered" ? "resolve" :
          bannerRevealedType === "gameover" ? "gameover" : "badend");
        el.classList.remove("stamp-in");
        void el.offsetWidth;
        el.classList.add("stamp-in");
      }
    }
    return;
  }
  if (!force && !stageReadingDone()) return;
  bannerRevealedType = bannerHoldType;
  bannerHoldType = null;
  const el = $(`${bannerRevealedType}-banner`);
  el.hidden = false;
  if (animate) {
    // スタンプ演出の音（#12）: 解決はファンファーレ、終・検証は沈む音
    window.GameSound?.play(
      bannerRevealedType === "recovered" ? "resolve" :
      bannerRevealedType === "gameover" ? "gameover" : "badend");
    el.classList.remove("stamp-in");
    void el.offsetWidth; // アニメーションを最初から再生させる
    el.classList.add("stamp-in");
  }
}
// 導入演出などで文言に cast が付いている間だけ、現場の立ち絵を差し替える。
// cast の無い文言に進んだら通常の場面の立ち絵へ戻す。
let stageCastOverride = null;
// 導入文言の既読はセッション＋seq単位で覚える。読み切る前に再読み込み
// したら現場の先頭に再び出し、読み切った後は最新文言の表示に戻る。
function introSeen(ev) {
  try { return localStorage.getItem(`intro-seen:${sessionId}:${ev.seq}`) === "1"; }
  catch { return false; }
}
function markIntroSeen(ev) {
  try { localStorage.setItem(`intro-seen:${sessionId}:${ev.seq}`, "1"); } catch { /* 保存できなくても表示は続く */ }
}
// 1ページの文字数: PC（721px以上）は200字、スマホ（720px以下）は従来の110字。
// スマホはステージが小さく、文字を増やすと立ち絵が隠れてしまうため据え置く。
function stagePageChars(kind) {
  const pc = window.matchMedia("(min-width: 721px)").matches;
  // プロローグ（intro）は場面のまとまりとして読ませたいが、ステージ内で
  // スクロールが必要になる量は1ページに入れない（超える分はページ送り）。
  // 351字を1ページにした実機確認でスクロールバーが出たため、収まる量に下げる。
  // 幅の狭いPC（721〜1100px）はステージ自体が細く1行の字数が減るので更に抑える。
  if (kind === "intro") {
    if (!pc) return 120;
    return window.matchMedia("(min-width: 1101px)").matches ? 240 : 180;
  }
  return pc ? 200 : 110;
}
function splitStagePages(text, kind) {
  const limit = stagePageChars(kind);
  if (kind === "intro" && String(text).length > limit) {
    // 導入文はページ数を先に決めて文単位で均等に割る。
    // 上限で機械的に切ると最後に短い切れ端ページが残るため。
    const sentences = String(text).match(/[^。！？\n]+[。！？]?|\n+/g) ?? [String(text)];
    const pageCount = Math.ceil(String(text).length / limit);
    const target = String(text).length / pageCount;
    const pages = [];
    let cur = "";
    for (const sen of sentences) {
      if (cur && pages.length < pageCount - 1 && cur.length + sen.length > target && cur.length >= target * 0.6) {
        pages.push(cur); cur = sen;
      } else {
        cur += sen;
      }
    }
    if (cur) pages.push(cur);
    return pages;
  }
  const sentences = String(text).match(/[^。！？\n]+[。！？]?|\n+/g) ?? [String(text)];
  const pages = [];
  let cur = "";
  for (const sen of sentences) {
    if (sen.length > limit) {
      if (cur) { pages.push(cur); cur = ""; }
      for (let i = 0; i < sen.length; i += limit) pages.push(sen.slice(i, i + limit));
    } else if (cur.length + sen.length > limit) {
      pages.push(cur); cur = sen;
    } else {
      cur += sen;
    }
  }
  if (cur || pages.length === 0) pages.push(cur);
  return pages;
}
// 「――ゲームオーバー。」は終幕の合図として、どこに出ても全部赤太字にする（#66）。
// シナリオ文言そのものは変えず、表示側で該当文字列だけを span で包む。
// 現場・読み直し・ノベル表示の共通経路にして、後から増える
// ゲームオーバーシナリオ（ミッション2のMZドボン等）でも自動で効くようにする。
function setGameOverHighlightedText(el, text) {
  const marker = "――ゲームオーバー。";
  el.textContent = "";
  String(text ?? "").split(marker).forEach((part, i) => {
    if (i > 0) {
      const span = document.createElement("span");
      span.className = "gameover-text";
      span.textContent = marker;
      el.appendChild(span);
    }
    if (part) el.appendChild(document.createTextNode(part));
  });
}
function renderStageMessage() {
  const box = $("stage-message");
  box.className = "stage-message" + (stageMessageKind ? ` ${stageMessageKind}` : "");
  setGameOverHighlightedText(box, stagePages[stagePageIdx] ?? "");
  $("stage-next").hidden = stagePageIdx >= stagePages.length - 1 && stageQueue.length === 0;
  // 導入文言を最後のページまで読んだら既読にする
  if (stageCurrentEvent?.kind === "intro" && stagePageIdx >= stagePages.length - 1) {
    markIntroSeen(stageCurrentEvent);
  }
}
function setMsgHidden(hidden) {
  $("stage").classList.toggle("msg-hidden", hidden);
  $("msg-toggle").setAttribute("aria-pressed", String(hidden));
  $("msg-toggle").setAttribute("aria-label", hidden ? "文言ウィンドウを表示" : "文言ウィンドウを隠す");
  $("msg-toggle").title = hidden ? "文言ウィンドウを表示" : "文言ウィンドウを隠す";
}
$("msg-toggle").addEventListener("click", () => setMsgHidden(!$("stage").classList.contains("msg-hidden")));
// 音声オン/オフ（#12）。初期状態は音なしで、状態は sound.js が保存する。
$("sound-toggle").addEventListener("click", () => window.GameSound?.toggle());
// ボタン操作の効果音。文言送り・聞き込み・音声切替は専用の音があるので除く。
document.addEventListener("click", (e) => {
  const btn = e.target.closest?.("button");
  if (!btn || btn.disabled) return;
  if (["stage-next", "novel-next", "sound-toggle"].includes(btn.id)) return;
  const cancel = /close|cancel|back/.test(btn.id) || btn.classList.contains("report-back");
  window.GameSound?.play(cancel ? "cancel" : "decide");
});
// 消している間はステージのタップ/クリックで戻す
$("stage").addEventListener("click", () => {
  if ($("stage").classList.contains("msg-hidden")) setMsgHidden(false);
});
function loadStageMessage(ev) {
  setMsgHidden(false); // 新しい文言が来たら自動で再表示
  stageCurrentEvent = ev;
  if (Array.isArray(ev.cast) && ev.cast.length > 0) {
    stageCastOverride = ev.cast;
    renderCastOverride();
  } else if (stageCastOverride) {
    stageCastOverride = null;
    render.prevSceneSig = null;
    if (latestState) renderStage(latestState);
  }
  stageMessageKind = ev.kind === "ai" ? "ai" : ev.kind === "celebration" ? "celebration" : ev.kind === "scene" ? "scene-divider" : ev.kind === "intro" ? "intro" : ev.kind === "notice" ? "notice" : "";
  const base = ev.kind === "scene" ? `―― ${ev.text} ――` : ev.text;
  // 場面区切りを末尾に付けた文言は、読み直し（notice の追い越し等）でも
  // 区切りが消えないよう stageSuffix として保持する（#45）。
  const text = ev.stageSuffix ? `${base}\n${ev.stageSuffix}` : base;
  stagePages = splitStagePages(text, ev.kind);
  stagePageIdx = 0;
  renderStageMessage();
}
function showStageMessage(ev, queueIfUnread = false) {
  // 場面区切り（scene）は見出しであり、独立した1ページとして順番待ちに
  // 入れない（#45）。成功文言の後ろに付いて届く区切りをキューに残すと、
  // キューが空でない間は後続の文言も全部順番待ちに入り、モーダル操作を
  // 続けるほど溜まって最後にまとめて解放されてしまう。直前の文言
  // （順番待ちの末尾／表示中）の末尾に付けて、その場で読める形にする。
  // バックログには appendLog が従来通り区切りの行を残す。
  // バッチの先頭で届く区切り（事件切り替え・開始時）は見出しとして出す。
  if (ev.kind === "scene" && stageBatchQueue) {
    const divider = `―― ${ev.text} ――`;
    const lastQueued = stageQueue[stageQueue.length - 1];
    if (lastQueued && lastQueued.kind !== "scene") {
      lastQueued.stageSuffix = lastQueued.stageSuffix ? `${lastQueued.stageSuffix}\n${divider}` : divider;
      return;
    }
    if (stageCurrentEvent && stageCurrentEvent.kind !== "scene" && stagePages.length > 0) {
      stageCurrentEvent.stageSuffix = stageCurrentEvent.stageSuffix
        ? `${stageCurrentEvent.stageSuffix}\n${divider}` : divider;
      stagePages[stagePages.length - 1] += `\n${divider}`;
      renderStageMessage();
      return;
    }
  }
  // 操作不可・前提条件の案内（notice）は、読みかけの後ろで待たせず現場にすぐ出す。
  // 読みかけは順番待ちの先頭へ戻し、案内を読み切ったら続きから読めるようにする。
  if (ev.kind === "notice") {
    if (stageCurrentEvent && stageCurrentEvent !== ev && stagePages.length > 0 &&
        (stagePageIdx < stagePages.length - 1 || stageQueue.length > 0)) {
      stageQueue.unshift(stageCurrentEvent);
    }
    loadStageMessage(ev);
    return;
  }
  // 読みかけ（未読ページあり／順番待ちあり）の文言は上書きせず、後ろに並べる。
  // バッドエンドシナリオを現場でページ送りして読み切ってから、
  // 相方の怒りの発言へ進めるようにするため。
  if (queueIfUnread && stagePages.length > 0 && (stagePageIdx < stagePages.length - 1 || stageQueue.length > 0 || stageBatchQueue)) {
    stageQueue.push(ev);
    renderStageMessage();
    return;
  }
  loadStageMessage(ev);
}
function advanceStageMessage() {
  window.GameSound?.play("page");
  if (stagePageIdx < stagePages.length - 1) {
    stagePageIdx += 1;
    renderStageMessage();
    maybeRevealBanner();
    return;
  }
  const next = stageQueue.shift();
  if (next) loadStageMessage(next);
  maybeRevealBanner();
}
$("stage-next").addEventListener("click", (e) => { e.stopPropagation(); advanceStageMessage(); });
$("stage-caption").addEventListener("click", advanceStageMessage);

function appendLog(ev, isNewest, queueIfUnread = false, opts = {}) {
  if (opts.stage !== false) showStageMessage(ev, queueIfUnread);
  const li = document.createElement("li");
  if (ev.kind === "ai") li.className = "ai";
  if (ev.kind === "celebration") li.className = "celebration";
  if (ev.kind === "notice") li.className = "notice";
  if (ev.kind === "scene") {
    li.className = "scene-divider";
    li.textContent = `―― ${ev.text} ――`;
    $("log").appendChild(li);
    scrollLogIfOpen();
    return;
  }
  if (isNewest) li.classList.add("new");
  setGameOverHighlightedText(li, ev.text);
  // ノベル的な読み：時系列に下へ積み、読み返せるようにする
  $("log").appendChild(li);
  scrollLogIfOpen();
}

// ---- 読み直し（バックログ）: メインウィンドウのオーバーレイとして開く ----
function scrollLogIfOpen() {
  if ($("backlog").hidden) return;
  const log = $("log");
  log.scrollTop = log.scrollHeight;
}
function openBacklog() {
  $("backlog").hidden = false; $("backlog-open").hidden = true; $("backlog-close").hidden = false;
  scrollLogIfOpen();
  $("backlog-close").focus();
}
function closeBacklog() { $("backlog").hidden = true; $("backlog-open").hidden = false; $("backlog-close").hidden = true; }
$("backlog-open").addEventListener("click", openBacklog);
$("backlog-close").addEventListener("click", closeBacklog);
// オーバーレイの余白（文言エリア以外）クリックで閉じる
$("backlog").addEventListener("click", (e) => { if (e.target === $("backlog")) closeBacklog(); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("backlog").hidden) closeBacklog();
});
// 最下部（最新）でさらに下へスクロールしようとしたら読み直しを終了する（エロゲーの挙動）。
// 到達しただけでは閉じず、しきい値を超えた分だけ蓄積してから閉じる（誤操作防止）。
let backlogOverScroll = 0;
let backlogOverScrollAt = 0;
function logAtBottom() {
  const log = $("log");
  return log.scrollTop + log.clientHeight >= log.scrollHeight - 2;
}
function backlogOverScrollBy(amount) {
  const now = Date.now();
  if (now - backlogOverScrollAt > 800) backlogOverScroll = 0;
  backlogOverScrollAt = now;
  backlogOverScroll += amount;
  if (backlogOverScroll >= 140) { backlogOverScroll = 0; closeBacklog(); }
}
$("log").addEventListener("wheel", (e) => {
  if ($("backlog").hidden) return;
  if (e.deltaY > 0 && logAtBottom()) { e.preventDefault(); backlogOverScrollBy(e.deltaY); }
  else backlogOverScroll = 0;
}, { passive: false });
let backlogTouchY = null;
$("log").addEventListener("touchstart", (e) => { backlogTouchY = e.touches[0].clientY; }, { passive: true });
$("log").addEventListener("touchmove", (e) => {
  if (backlogTouchY === null || $("backlog").hidden) return;
  const y = e.touches[0].clientY;
  const dy = backlogTouchY - y; // 上スワイプ（下方向へ進む）で正
  backlogTouchY = y;
  if (dy > 0 && logAtBottom()) backlogOverScrollBy(dy * 1.5);
  else if (dy < 0) backlogOverScroll = 0;
}, { passive: true });
$("log").addEventListener("touchend", () => { backlogTouchY = null; }, { passive: true });
// ステージ上でホイール上でも読み直しを開く（デスクトップのみ。タッチは誤操作防止のため無効）
$("stage").addEventListener("wheel", (e) => {
  // 読み直しを開く時はページ/カラムのスクロールへ伝播させない
  if (e.deltaY < 0 && $("backlog").hidden) { e.preventDefault(); openBacklog(); }
}, { passive: false });
// タッチの上スワイプでは読み直しを開かない（誤操作防止。開くのはdocアイコンのみ）

function render(state) {
  latestState = state;
  $("debug-panel").hidden = !(debugRequested && state.debugEnabled);
  if (state.mission) {
    // 事件名・状態は事件簿で読めるため、見出し帯は出さない。目標文だけ事件簿内に残す。
    $("mission-goal").textContent = `${state.mission.goal} 手がかりは画面の中、組み立て方と照合は相方のAIが知っている。`;
  }

  // 結末シナリオの全文はバナーではなく「現場」の文言レイヤーで読む。
  // バナーは見出しと再挑戦／検証し直しの導線だけに留める。
  // バナーは同時に1枚だけ。デバッグ操作等で状態が重なっても積み重ならないよう、
  // 現在の結末として重い順（ゲームオーバー＞告発の検証＞解決）を優先する。
  const banner = state.gameOver ? "gameover" : state.badEnd ? "badend" : state.recovered ? "recovered" : null;
  // BGMは場面で切り替える（#12）: 解決=解決、ゲームオーバー/検証・警告/夜=緊張、
  // 事務所=日常、それ以外の現場=現場
  const bg = state.scene?.bg ?? "";
  window.GameSound?.setScene(
    banner === "recovered" ? "clear" :
    banner || state.scene?.mood === "alert" || /alert|night/.test(bg) ? "tension" :
    bg.startsWith("office") || !bg ? "office" : "field");
  // 新しい結末が出たら、シナリオを読み終わるまで帯を伏せる（#42）。
  // 表示判定は fetchEvents 後とページ送り時の maybeRevealBanner が行う。
  if (!banner) {
    bannerHoldType = null;
    bannerRevealedType = null;
  } else if (banner !== bannerRevealedType && banner !== bannerHoldType) {
    bannerHoldType = banner;
    bannerRevealedType = null;
  }
  $("gameover-banner").hidden = bannerRevealedType !== "gameover";
  $("badend-banner").hidden = bannerRevealedType !== "badend";
  $("recovered-banner").hidden = bannerRevealedType !== "recovered";

  renderCasebook(state);
  renderStage(state);

  if (banner === "recovered" && state.clearMessage) $("banner-main").textContent = state.clearMessage;
  if (banner === "recovered" && state.clearWord) {
    $("clear-word-line").textContent = state.celebrated
      ? ""
      : `達成キーワードは「${state.clearWord}」。AIに「ゲームのお祝い：${state.clearWord}」と話しかけてみよう。`;
    $("celebrated-line").textContent = state.celebrated ? "🎉 AIからお祝いが届いたよ" : "";
  }

  // 次の事件への導線（解決バナーの中に明示する）
  const nextBtn = $("next-case-btn");
  const nextLine = $("next-case-line");
  if (banner === "recovered" && state.casebook) {
    const next = state.casebook.find((c) => c.status === "open" && !c.started) ?? state.casebook.find((c) => c.status === "open");
    if (next) {
      nextLine.textContent = "事件簿に、新しい依頼が届いています。";
      nextBtn.hidden = false;
      nextBtn.textContent = `次の事件へ進む：ミッション${next.no}「${next.title}」`;
      nextBtn.onclick = async () => { history.pushState(null, "", location.pathname + location.search); showRoom(); await postAction({ spot: "select_mission", mission: next.id }); };
    } else if (state.allCleared) {
      nextLine.textContent = "事件簿の依頼は、すべて解決済みです。おつかれさま！";
      nextBtn.hidden = true;
    } else {
      nextLine.textContent = "";
      nextBtn.hidden = true;
    }
  } else {
    nextLine.textContent = "";
    nextBtn.hidden = true;
  }

  // システム一覧（スポット）。状態が変わった時だけ作り直す（クリック中の差し替え防止）。
  const spotsSig = state.spots
    .map((sp) => [sp.id, sp.note, sp.badge, sp.done, sp.hint ?? ""].join(":"))
    .join("|") + `#${state.stage}`;
  const stage = $("spots");
  if (spotsSig !== render.prevSpotsSig) {
    render.prevSpotsSig = spotsSig;
    stage.innerHTML = "";
    for (const sp of state.spots) {
      const cell = document.createElement("div");
      cell.className = "spot-cell";
      const b = document.createElement("button");
      b.className = "spot" + (sp.done ? " is-done" : state.currentSpot === sp.id ? " is-current" : "");
      b.dataset.spot = sp.id;
      const label = document.createElement("span");
      label.className = "spot-label";
      label.textContent = sp.label;
      const note = document.createElement("span");
      note.className = "spot-note";
      note.textContent = sp.note;
      b.append(label, note);
      if (sp.badge) {
        const badge = document.createElement("span");
        badge.className = "badge" + (sp.done ? " done" : "");
        badge.textContent = sp.done ? "✓" : sp.badge;
        b.appendChild(badge);
      }
      if (prevNotes[sp.id] !== undefined && prevNotes[sp.id] !== sp.note) {
        b.classList.add("flash");
      }
      prevNotes[sp.id] = sp.note;
      b.addEventListener("click", () => onSpot(sp.id));
      cell.appendChild(b);
      // ヒント文は折りたたみ（デフォルト閉）。見たい人だけが開く。
      if (sp.hint) {
        const fold = document.createElement("details");
        fold.className = "hint-fold spot-hint";
        const sum = document.createElement("summary");
        sum.textContent = "ヒント";
        const hp = document.createElement("p");
        hp.className = "note";
        hp.textContent = sp.hint;
        fold.append(sum, hp);
        cell.appendChild(fold);
      }
      stage.appendChild(cell);
    }
  }

  $("inventory").textContent =
    state.inventory.length > 0 ? state.inventory.join("、") : "（なし）";

  // 報告書（クリア後のみ）は別ビュー #report で読む。本編には入口ボタンだけ出す。
  // ミッションごとに内容が違うので、署名は内容で作る
  $("report-btn").hidden = !state.debrief;
  $("x-share-btn").hidden = banner !== "recovered" || !state.allCleared;
  $("report-btn-gameover").hidden = !state.debrief;
  if (state.gameOverReportLabel) $("report-btn-gameover").textContent = state.gameOverReportLabel;
  $("report-empty").hidden = !!state.debrief;
  if (state.mission) $("report-mission").textContent = `ミッション${state.mission.no}：${state.mission.title}`;
  if (state.debrief) {
    const sig = (state.mission?.id ?? "") + ":" + state.debrief.map((d) => d.title).join("|");
    if (render.prevDebriefSig !== sig) {
      render.prevDebriefSig = sig;
      const wrap = $("debrief");
      wrap.innerHTML = "";
      if (state.debriefIntro) {
        const intro = document.createElement("p");
        intro.className = "note";
        intro.textContent = state.debriefIntro;
        wrap.appendChild(intro);
      }
      for (const d of state.debrief) {
        const div = document.createElement("div");
        div.className = "debrief-item";
        const h = document.createElement("h3");
        h.textContent = d.title;
        const p1 = document.createElement("p");
        p1.textContent = d.learned;
        const p2 = document.createElement("p");
        p2.className = "defense";
        p2.textContent = d.defense;
        div.append(h, p1, p2);
        wrap.appendChild(div);
      }
    }
  } else if (render.prevDebriefSig !== null) {
    $("debrief").innerHTML = "";
    render.prevDebriefSig = null;
  }

  renderMailDialog(state);
  renderFilesDialog(state);
  renderImagesDialog(state);
  renderDocDialog(state);
  renderAccuseDialog(state);
  renderDialogFields(state);

  // キーワード
  const kw = $("keywords");
  const kwSig = state.keywords.join("|");
  if (kwSig === render.prevKwSig) return;
  render.prevKwSig = kwSig;
  kw.innerHTML = "";
  if (state.keywords.length === 0) {
    const li = document.createElement("li");
    li.textContent = "いまは特にないみたい。";
    kw.appendChild(li);
  }
  for (const k of state.keywords) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.className = "kw-chip";
    btn.innerHTML = `AIに <span class="kw"></span> と聞いてみよう（タップでコピー）`;
    btn.querySelector(".kw").textContent = `「ゲームのヒント：${k}」`;
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(`ゲームのヒント：${k}`);
        const sp = document.createElement("span");
        sp.className = "copied";
        sp.textContent = "コピーしました";
        btn.appendChild(sp);
        setTimeout(() => sp.remove(), 2000);
      } catch {
        /* コピーできない環境では何もしない（文面は画面で読める） */
      }
    });
    li.appendChild(btn);
    kw.appendChild(li);
  }
}

// ---- ダイアログの表示内容 ----

function renderMailDialog(state) {
  if ($("mail-dialog").hidden) return;
  $("mail-lock-note").hidden = !(state.mailLockSeconds > 0);
  if (state.mailLockSeconds > 0) {
    $("mail-lock-note").textContent = `セキュリティ部門がメール確認を一時停止しています（あと約${state.mailLockSeconds}秒）。`;
  }
  // 選択中IDも判定に入れる。入れないと既読メールを選び直した時に
  // 一覧が再描画されず、選択マーカーが前の項目に残る（#62）。
  const sig = state.mails.map((m) => `${m.id}:${m.read ? 1 : 0}`).join("|") + `#${state.judged}#${selectedMailId ?? ""}`;
  if (sig === render.prevMailSig) return;
  render.prevMailSig = sig;
  const list = $("mail-list");
  list.innerHTML = "";
  for (const mail of state.mails) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = "mail-item" + (mail.read ? "" : " unread") + (mail.id === selectedMailId ? " selected" : "");
    const from = document.createElement("span");
    from.className = "m-from";
    from.textContent = mail.from;
    const subj = document.createElement("span");
    subj.className = "m-subject";
    subj.textContent = mail.subject;
    b.append(from, subj);
    b.addEventListener("click", () => selectMail(mail.id));
    li.appendChild(b);
    list.appendChild(li);
  }
  showSelectedMail(state);
}

function showSelectedMail(state) {
  const mail = state.mails.find((m) => m.id === selectedMailId);
  if (!mail) {
    $("mail-meta").textContent = "左の一覧からメールを選んでください。";
    $("mail-body").textContent = "";
    $("mail-judge-btn").disabled = true;
    return;
  }
  $("mail-meta").textContent = `差出人：${mail.from}\n件名：${mail.subject}`;
  $("mail-body").textContent = mail.body;
  // 確認済み／ロック中でも押せるようにし、操作不可の案内を現場に出す（#34）。
  $("mail-judge-btn").disabled = false;
  $("mail-judge-btn").textContent = state.judged ? "本物の院内通知は確認済み" : "このメールを本物として採用";
}

async function selectMail(id) {
  selectedMailId = id;
  const { newest } = await postAction({ spot: "mail_open", id });
  if (newest?.kind === "notice") $("mail-message").textContent = newest.text;
  if (latestState) renderMailDialog(latestState);
}

function renderDialogFields(state) {
  if (state.loginId) $("terminal-login-id").textContent = state.loginId;
  if (state.backup) {
    $("backup-gen").textContent = state.backup.gen;
    $("backup-cipher").textContent = state.backup.ciphertext;
  }
  if (state.challenge != null) $("twofa-challenge").textContent = state.challenge;
}


// ---- 事件簿 ----

function renderCasebook(state) {
  if (!state.casebook) return;
  const sig = state.casebook.map((c) => `${c.id}:${c.status}`).join("|");
  if (sig === render.prevCaseSig) return;
  render.prevCaseSig = sig;
  const ul = $("casebook");
  ul.innerHTML = "";
  for (const c of state.casebook) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = "case-item" + (c.status === "current" ? " is-current" : c.status === "cleared" ? " is-cleared" : c.status === "locked" ? " is-locked" : c.started ? "" : " is-new");
    // 未解放の事件も押せるようにし、操作不可の案内を現場に出す（#34）。
    b.disabled = c.status === "current";
    const title = document.createElement("span");
    title.className = "case-title";
    title.textContent = `${c.no}. ${c.title}`;
    const st = document.createElement("span");
    st.className = "case-status";
    st.textContent = c.status === "cleared" ? "解決" : c.status === "current" ? "調査中" : c.status === "locked" ? "" : c.started ? "途中" : "NEW";
    b.append(title, st);
    b.addEventListener("click", async () => {
      for (const d of ["mail-dialog", "files-dialog", "images-dialog", "doc-dialog", "accuse-dialog", "material-dialog"]) closeDialog(d);
      if (novel) endNovel();
      await postAction({ spot: "select_mission", mission: c.id });
    });
    li.appendChild(b);
    ul.appendChild(li);
  }
}

// ---- ステージ（ノベルUI） ----
// 立ち絵は public/char/ の実素材（名前で対応付け）。頭の高さは全員そろえる。
// cast に img があればそちらを優先し、
// 画像が無い・読めない場合はプレースホルダのシルエットに落とす。

const CHAR_IMG = {
  "佐伯 恒一": "char/saeki-koichi.webp",
  "藤田 美穂": "char/fujita-miho.webp",
  "山田 美穂": "char/fujita-miho.webp", // 旧名（改名前セッション互換）
  "山田": "char/fujita-miho.webp",
  "小林 ユイ": "char/kobayashi-yui.webp",
  "高田 美咲": "char/takada-misaki.webp",
  "大野 隆": "char/ono-takashi.webp",
  "中村 健": "char/nakamura-ken.webp",
  "伊藤 紬": "char/ito-tsumugi.webp",
  "伊藤 葵": "char/ito-tsumugi.webp", // 旧名（改名前セッション互換）
  "大場 恒夫": "char/oba-tsuneo.webp",
  "岡本 悠太": "char/okamoto-yuta.webp",
  "岡本 健": "char/okamoto-yuta.webp", // 旧名（改名前セッション互換）
  "瀬戸 海": "char/seto-kai.webp",
  "田村 さくら": "char/tamura-sakura.webp",
  "森川 楓": "char/morikawa-kaede.webp",
  "森川 葵": "char/morikawa-kaede.webp", // 旧名（改名前セッション互換）
  "安田 修（ヤス）": "char/yasuda-osamu.webp",
  "高橋 誠": "char/takahashi-makoto.webp",
  "高橋誠": "char/takahashi-makoto.webp",
};

// 手前に立たせるキャラの表示倍率（中村さんは圧のため少し前へ）
const CHAR_SCALE = { "中村 健": 1.15 };

function silhouetteSVG(color) {
  return `<svg viewBox="0 0 100 140" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="50" cy="34" r="20" fill="${color}"/><path d="M14 140c2-34 16-52 36-52s34 18 36 52z" fill="${color}"/></svg>`;
}

// 表情差分（#60）: 本体と同じ寸法の目閉じ／口開きを重ねて切り替える。
// 差分ファイル名は本体から導く（char/<slug>.webp →
// char/<slug>-eyes-closed.webp / char/<slug>-mouth-open.webp）。
// 差分が未配置・読めない場合はその差分だけ外し、本体表示は壊さない。
function castDiffSrc(src, kind) {
  return src.endsWith(".webp") ? src.replace(/\.webp$/, `-${kind}.webp`) : null;
}
const castReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// 瞬きは全員、口パクは発言中の話者だけ。タイマーは要素が外れたら止まる
// （renderCastSlots / renderNovelCast の innerHTML 差し替えで自然に終了）。
function startCastAnim(figure, speaking) {
  figure.dataset.charAnim = speaking ? "blink+mouth" : "blink";
  if (castReducedMotion()) return;
  const blink = () => {
    if (!figure.isConnected) return;
    figure.classList.add("blinking");
    setTimeout(() => {
      figure.classList.remove("blinking");
      if (!figure.isConnected) return;
      // たまに二度瞬きする
      if (Math.random() < 0.18) {
        setTimeout(blink, 180);
      } else {
        setTimeout(blink, 2400 + Math.random() * 3200);
      }
    }, 130);
  };
  setTimeout(blink, 900 + Math.random() * 3200);
  if (!speaking) return;
  const mouth = () => {
    if (!figure.isConnected) return;
    const open = !figure.classList.contains("mouth-open");
    figure.classList.toggle("mouth-open", open);
    // 開閉の間隔を揺らし、閉じたまま少し間を置くこともある
    const wait = open
      ? 110 + Math.random() * 110
      : 90 + Math.random() * (Math.random() < 0.22 ? 320 : 130);
    setTimeout(mouth, wait);
  };
  setTimeout(mouth, 160);
}

function fillCastSlot(div, member, speaking = false) {
  const src = member.img ?? CHAR_IMG[member.name];
  if (src) {
    const figure = document.createElement("div");
    figure.className = "cast-figure";
    const img = document.createElement("img");
    img.src = src;
    img.alt = member.name;
    img.className = "cast-img";
    const scale = CHAR_SCALE[member.name];
    if (scale) {
      // 表示高さはCSS側（--cast-h）が決める。倍率だけ渡して頭切れ上限もCSSに任せる
      img.style.setProperty("--cast-scale", String(scale));
      figure.style.setProperty("--cast-scale", String(scale));
    }
    img.addEventListener("error", () => {
      const ph = document.createElement("div");
      ph.className = "cast-silhouette";
      ph.innerHTML = silhouetteSVG(member.color ?? "#8a93a6");
      figure.replaceWith(ph);
    }, { once: true });
    figure.appendChild(img);
    for (const [kind, cls] of [["eyes-closed", "cast-eyes"], ["mouth-open", "cast-mouth"]]) {
      const diffSrc = castDiffSrc(src, kind);
      if (!diffSrc) continue;
      const overlay = document.createElement("img");
      overlay.src = diffSrc;
      overlay.alt = "";
      overlay.setAttribute("aria-hidden", "true");
      overlay.className = `cast-img cast-overlay ${cls}`;
      overlay.dataset.diff = kind;
      if (scale) overlay.style.setProperty("--cast-scale", String(scale));
      overlay.addEventListener("error", () => overlay.remove(), { once: true });
      figure.appendChild(overlay);
    }
    div.appendChild(figure);
    startCastAnim(figure, speaking);
  } else {
    const ph = document.createElement("div");
    ph.className = "cast-silhouette";
    ph.innerHTML = silhouetteSVG(member.color ?? "#8a93a6");
    div.appendChild(ph);
  }
  const name = document.createElement("div");
  name.className = "cast-name";
  name.textContent = member.name;
  const role = document.createElement("div");
  role.className = "cast-role";
  role.textContent = member.role;
  div.append(name, role);
}

// castが1人だけの場面では、元のslotに関わらず中央に立たせる。
// 2人以上は従来の左右配置（slot指定）を維持する。
function castBySlot(cast) {
  const list = cast ?? [];
  if (list.length === 1) return { center: list[0] };
  const bySlot = {};
  for (const member of list) {
    if (!(member.slot in bySlot)) bySlot[member.slot] = member;
  }
  return bySlot;
}

function renderCastSlots(castList) {
  const cast = $("stage-cast");
  cast.innerHTML = "";
  const bySlot = castBySlot(castList);
  for (const slot of ["left", "center", "right"]) {
    const member = bySlot[slot];
    const div = document.createElement("div");
    div.className = `cast-slot slot-${slot}` + (member ? "" : " empty");
    if (member) fillCastSlot(div, member);
    cast.appendChild(div);
  }
}
// 導入演出の立ち絵差し替え（1人なら castBySlot で中央に立つ。スマホも同じ文法）
function renderCastOverride() {
  if (novel || !stageCastOverride) return;
  renderCastSlots(stageCastOverride);
}
function renderStage(state) {
  if (!state.scene) return;
  if (novel) return; // ノベルパート再生中はステージをノベル側が管理する
  const sc = state.scene;
  const sig = [sc.key, sc.mood, (sc.cast ?? []).map((c) => `${c.slot}:${c.name}:${c.img ?? ""}`).join(","), sc.caption].join("|");
  if (sig === render.prevSceneSig) return;
  render.prevSceneSig = sig;
  const stage = $("stage");
  stage.className = `stage bg-${sc.bg} mood-${sc.mood}`;
  // 導入演出中は文言側の cast（ユイさん一人）を優先し、場面の cast で上書きしない
  renderCastSlots(stageCastOverride ?? sc.cast);
  $("stage-caption-text").textContent = sc.caption ?? "";
}

// ---- ノベルパート（聞き込み） ----
// ステージ上に立ち絵＋名前プレート＋テキストウィンドウを出し、1行ずつ送る。
// 発言中の話者は明るく（speaking）、他の話者は落とす（dimmed）。地の文は名前プレートなし。

let novel = null; // { spotId, title, cast, lines, idx }

// 聞き込みのページ送りがくどくならないよう、同じ話者の連続行は
// ステージ内でスクロールなしに収まる量（プロローグと同じ上限）まで
// 1ページにまとめる。冒頭の見出し（地の文）は最初の台詞ページに含める。
// 話者が変わる行と、台詞の後の注記（地の文）はまとめない。
// まとめた台詞は「…」「…」と鉤括弧を並べず、1つの鉤括弧の中で
// 改行して読ませる。表示だけの整形で、手がかりの文言は変えない。
function unwrapDialogue(text) {
  const s = String(text);
  if (!s.startsWith("「") || !s.endsWith("」")) return null;
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "「") depth++;
    else if (s[i] === "」") depth--;
    // 途中で閉じ切る文（「…」…「…」）は外側だけを剥がさない。
    if (depth === 0 && i < s.length - 1) return null;
  }
  return depth === 0 ? s.slice(1, -1) : null;
}
function renderNovelPage(parts) {
  const speaker = parts.find((p) => p.speaker)?.speaker ?? null;
  const narration = parts.filter((p) => !p.speaker).map((p) => p.text);
  const dialogue = parts.filter((p) => p.speaker).map((p) => p.text);
  const unwrapped = dialogue.map(unwrapDialogue);
  const dialogueText =
    dialogue.length === 0
      ? ""
      : unwrapped.every((t) => t !== null)
        ? `「${unwrapped.join("\n")}」`
        : dialogue.join("\n");
  return {
    speaker,
    text: [...narration, dialogueText].filter(Boolean).join("\n"),
  };
}
function packNovelLines(lines) {
  const limit = stagePageChars("intro");
  const pages = [];
  for (const line of lines) {
    const cur = pages[pages.length - 1];
    const curSpeaker = cur ? renderNovelPage(cur).speaker : null;
    const candidate = cur ? [...cur, line] : null;
    const mergeable =
      candidate &&
      (curSpeaker === line.speaker || (curSpeaker === null && line.speaker)) &&
      renderNovelPage(candidate).text.length <= limit;
    if (mergeable) cur.push(line);
    else pages.push([line]);
  }
  return pages.map(renderNovelPage);
}

function startNovel(spotId, dlg) {
  if (!dlg || !Array.isArray(dlg.lines) || dlg.lines.length === 0) return;
  window.GameSound?.play("interview");
  novel = { spotId, title: dlg.title ?? "", cast: dlg.cast ?? [], lines: packNovelLines(dlg.lines), idx: 0 };
  // ダイアログに bg があれば、再生中だけステージ背景をその場所に切り替える。
  // 終了時は endNovel → renderStage が場面の背景に戻す。
  if (dlg.bg) $("stage").className = `stage bg-${dlg.bg}`;
  setMsgHidden(false);
  $("novel-window").hidden = false;
  $("stage-caption").hidden = true;
  showNovelLine();
}

function renderNovelCast() {
  const line = novel.lines[novel.idx];
  const cast = $("stage-cast");
  cast.innerHTML = "";
  const bySlot = castBySlot(novel.cast);
  for (const slot of ["left", "center", "right"]) {
    const member = bySlot[slot];
    const div = document.createElement("div");
    div.className = `cast-slot slot-${slot}` + (member ? "" : " empty");
    if (member) {
      const speaking = Boolean(line.speaker && member.name === line.speaker);
      div.classList.add(speaking ? "speaking" : "dimmed");
      fillCastSlot(div, member, speaking);
    }
    cast.appendChild(div);
  }
}

function showNovelLine() {
  const line = novel.lines[novel.idx];
  renderNovelCast();
  const nameEl = $("novel-name");
  if (line.speaker) {
    nameEl.textContent = line.speaker;
    nameEl.hidden = false;
  } else {
    nameEl.hidden = true;
  }
  setGameOverHighlightedText($("novel-text"), line.text);
  $("novel-progress").textContent = `${novel.title}　${novel.idx + 1} / ${novel.lines.length}`;
  $("novel-next").textContent = novel.idx >= novel.lines.length - 1 ? "閉じる" : "▼ 次へ";
}

function advanceNovel() {
  if (!novel) return;
  window.GameSound?.play("page");
  if (novel.idx >= novel.lines.length - 1) {
    endNovel();
    return;
  }
  novel.idx += 1;
  showNovelLine();
}

function endNovel() {
  novel = null;
  $("novel-window").hidden = true;
  $("stage-caption").hidden = false;
  render.prevSceneSig = null;
  if (latestState) renderStage(latestState);
}

$("novel-window").addEventListener("click", advanceNovel);

// ---- 資料ダイアログ（汎用モーダル） ----

function openMaterialDialog(mat) {
  if (!mat) return;
  $("material-title").textContent = mat.title ?? "資料";
  $("material-body").textContent = mat.text ?? "";
  $("material-dialog").hidden = false;
}

// ---- ファイル鑑定ダイアログ（ミッション2） ----

function renderFilesDialog(state) {
  if ($("files-dialog").hidden || !state.files) return;
  $("files-lock-note").hidden = !(state.filesLockSeconds > 0);
  if (state.filesLockSeconds > 0) {
    $("files-lock-note").textContent = `鑑定アラートのため、応募フォルダは一時ロックされています（あと約${state.filesLockSeconds}秒）。`;
  }
  // 選択中IDも判定に入れる（病院編メールと同じ仕組み。#62）。
  // 開封済みファイルの再選択は送信しないため、ここで拾わないと
  // 選択マーカーが前の項目に残り続ける。
  const sig = state.files.map((f) => `${f.id}:${f.opened ? 1 : 0}`).join("|") + `#${state.identified}#${selectedFileId ?? ""}`;
  if (sig === render.prevFilesSig) return;
  render.prevFilesSig = sig;
  const list = $("file-list");
  list.innerHTML = "";
  for (const f of state.files) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = "mail-item" + (f.opened ? "" : " unread") + (f.id === selectedFileId ? " selected" : "");
    const nm = document.createElement("span");
    nm.className = "m-from";
    nm.textContent = f.name;
    const meta = document.createElement("span");
    meta.className = "m-subject";
    meta.textContent = `申告者：${f.entrant}／${f.size}${f.opened ? "／開封済み" : ""}`;
    b.append(nm, meta);
    b.addEventListener("click", () => selectFile(f.id));
    li.appendChild(b);
    list.appendChild(li);
  }
  showSelectedFile(state);
}

function showSelectedFile(state) {
  const f = (state.files ?? []).find((x) => x.id === selectedFileId);
  if (!f) {
    $("file-meta").textContent = "左の一覧からファイルを選んでください。";
    $("file-body").textContent = "";
    $("file-verdict-btn").disabled = true;
    return;
  }
  $("file-meta").textContent = `${f.name}（申告者：${f.entrant}、サイズ：${f.size}）`;
  $("file-body").textContent = f.detail
    ? `先頭バイト（ヘッダ）：${f.detail.header}
メタデータ：${f.detail.exif}`
    : "（未開封です。選ぶと開封します）";
  // 未開封／特定済み／ロック中でも押せるようにし、操作不可の案内を現場に出す（#34）。
  $("file-verdict-btn").disabled = false;
  $("file-verdict-btn").textContent = state.identified ? "本物の応募作品は特定済み" : "これが本物の応募作品だと特定する";
}

async function selectFile(id) {
  selectedFileId = id;
  const st = latestState;
  const f = st?.files?.find((x) => x.id === id);
  if (f && !f.opened) {
    const { newest } = await postAction({ spot: "file_open", id });
    if (newest?.kind === "notice") $("file-message").textContent = newest.text;
  }
  // 開封済みの再選択でもその場で一覧を描き直し、マーカーを移す（#62）。
  if (latestState) renderFilesDialog(latestState);
}

// ---- 画像データダイアログ（ミッション3） ----

function renderImagesDialog(state) {
  if ($("images-dialog").hidden || !state.images) return;
  // 選択中IDも判定に入れる（病院編メール・応募フォルダと同じ仕組み。#62）。
  const sig = state.images.map((i) => `${i.id}:${i.opened ? 1 : 0}`).join("|") + `#${selectedImageId ?? ""}`;
  if (sig === render.prevImagesSig) return;
  render.prevImagesSig = sig;
  const list = $("image-list");
  list.innerHTML = "";
  for (const im of state.images) {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.className = "mail-item" + (im.opened ? "" : " unread") + (im.id === selectedImageId ? " selected" : "");
    const nm = document.createElement("span");
    nm.className = "m-from";
    nm.textContent = im.label;
    const meta = document.createElement("span");
    meta.className = "m-subject";
    meta.textContent = im.opened ? "開封済み（画像とピクセルデータ表示中）" : "未開封";
    b.append(nm, meta);
    b.addEventListener("click", () => selectImage(im.id));
    li.appendChild(b);
    list.appendChild(li);
  }
  showSelectedImage(state);
}

function showSelectedImage(state) {
  const im = (state.images ?? []).find((x) => x.id === selectedImageId);
  const preview = $("image-preview");
  if (!im) {
    $("image-meta").textContent = "左の一覧から画像を選んでください。";
    $("image-body").textContent = "";
    preview.hidden = true;
    preview.removeAttribute("src");
    return;
  }
  $("image-meta").textContent = im.label;
  if (im.opened && im.png && state.sessionId) {
    preview.src = `/api/sessions/${state.sessionId}/images/${im.id}.png`;
    preview.alt = im.label;
    preview.hidden = false;
  } else {
    preview.hidden = true;
    preview.removeAttribute("src");
  }
  $("image-body").textContent = im.pixels ?? "（未開封です。選ぶと開封します）";
}

async function selectImage(id) {
  selectedImageId = id;
  const st = latestState;
  const im = st?.images?.find((x) => x.id === id);
  if (im && !im.opened) await postAction({ spot: "image_open", id });
  // 開封済みの再選択でもその場で一覧を描き直し、マーカーを移す（#62）。
  if (latestState) renderImagesDialog(latestState);
}

// ---- 押収文書ダイアログ（ミッション4） ----

function renderDocDialog(state) {
  if ($("doc-dialog").hidden || !state.doc) return;
  $("doc-title").textContent = state.doc.title ?? "";
  $("doc-meta").innerHTML = "";
  for (const [k, v] of state.doc.meta ?? []) {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    $("doc-meta").append(dt, dd);
  }
  $("doc-source").textContent = state.doc.source;
  $("doc-body").textContent = state.doc.text;
}

// ---- 告発ダイアログ（ミッション4） ----

function renderAccuseDialog(state) {
  if ($("accuse-dialog").hidden || !state.suspects) return;
  const sig = state.suspects.map((x) => x.id).join("|") + `#${state.resolved}`;
  if (sig === render.prevAccuseSig) return;
  render.prevAccuseSig = sig;
  const list = $("accuse-list");
  list.innerHTML = "";
  for (const su of state.suspects) {
    const b = document.createElement("button");
    b.className = "accuse-btn";
    const nm = document.createElement("span");
    nm.className = "spot-label";
    nm.textContent = su.name;
    const role = document.createElement("span");
    role.className = "spot-note";
    role.textContent = su.role;
    b.append(nm, role);
    b.addEventListener("click", () => {
      // 告発は取り返しがつかないため、確定前に必ず確認を挟む（誤タップ防止）
      $("accuse-confirm-text").textContent =
        `本当に${su.name}さんを告発しますか？ 告発は取り返しがつきません。根拠のない決めつけは、ゲームオーバーになることがあります。`;
      $("accuse-confirm").hidden = false;
      $("accuse-confirm-yes").onclick = async () => {
        window.GameSound?.play("accuse");
        $("accuse-confirm").hidden = true;
        const { state: st2, newest } = await postAction({ spot: "accuse", suspect: su.id });
        if (st2 && (st2.resolved || st2.gameOver || st2.badEnd)) {
          // 結末はダイアログではなく「現場」の文言レイヤーでページ送りして読む。
          // 全文は読み直し（バックログ）にも記録されている。
          $("accuse-message").textContent = "";
          closeDialog("accuse-dialog");
        } else {
          // 証拠不足などで告発が成立しなかった時だけ、理由をダイアログに出す。
          $("accuse-message").textContent = newest ? newest.text : "";
        }
      };
      $("accuse-confirm-no").onclick = () => { $("accuse-confirm").hidden = true; };
    });
    list.appendChild(b);
  }
}

// ---- スポット操作 ----

async function onSpot(spotId) {
  const st = latestState;
  if (!st) return;
  // ノベルパート再生中に別のスポットを押したら、ノベルを畳んで通常表示に戻す
  if (novel && spotId !== novel.spotId) endNovel();
  // 資料スポット（UI基準）：既読なら再投稿せず、汎用モーダルで即表示する。
  // モーダルで読める全文は現場・バックログに出さない（#34）。
  if (st.materials?.[spotId]) {
    openMaterialDialog(st.materials[spotId]);
    return;
  }
  // 聞き込みスポット：既読なら再投稿せず、dialogues からノベルパートを再生する。
  if (st.dialogues?.[spotId]) {
    startNovel(spotId, st.dialogues[spotId]);
    return;
  }
  closeDialog("material-dialog");
  if (spotId === "mail") {
    $("mail-message").textContent = "";
    $("mail-dialog").hidden = false;
    render.prevMailSig = null;
    renderMailDialog(st);
    return;
  }
  if (spotId === "terminal" && st.judged && !st.loggedIn) {
    $("terminal-message").textContent = "";
    $("terminal-dialog").hidden = false;
    $("terminal-password").value = "";
    setTimeout(() => $("terminal-password").focus(), 50);
    return;
  }
  if (spotId === "backup" && st.loggedIn && !st.backup?.decrypted) {
    $("backup-message").textContent = "";
    $("backup-dialog").hidden = false;
    $("backup-answer").value = "";
    // 暗号文はモーダル表示とbrief資料で相方へ渡る（現場には出さない）
    await postAction({ spot: "backup" });
    return;
  }
  if (spotId === "twofa" && st.backup?.decrypted && !st.authDone) {
    $("twofa-message").textContent = "";
    $("twofa-dialog").hidden = false;
    $("twofa-code").value = "";
    setTimeout(() => $("twofa-code").focus(), 50);
    return;
  }
  if (spotId === "files") {
    $("file-message").textContent = "";
    $("files-dialog").hidden = false;
    render.prevFilesSig = null;
    renderFilesDialog(st);
    return;
  }
  if (spotId === "images") {
    $("image-message").textContent = "";
    $("images-dialog").hidden = false;
    render.prevImagesSig = null;
    renderImagesDialog(st);
    return;
  }
  if (spotId === "extract") {
    if (st.images?.some((i) => i.opened) && !st.extracted) {
      $("extract-message").textContent = "";
      $("extract-dialog").hidden = false;
      $("extract-answer").value = "";
      setTimeout(() => $("extract-answer").focus(), 50);
      return;
    }
    await postAction({ spot: spotId });
    return;
  }
  if (spotId === "doc") {
    const { state } = await postAction({ spot: "doc" });
    if (state?.doc) {
      $("doc-message").textContent = "";
      $("doc-dialog").hidden = false;
      renderDocDialog(state);
    } else if (state?.materials?.doc) {
      openMaterialDialog(state.materials.doc);
    }
    return;
  }
  if (spotId === "accuse") {
    if (st.resolved) { await postAction({ spot: "accuse" }); return; }
    $("accuse-message").textContent = "";
    $("accuse-dialog").hidden = false;
    render.prevAccuseSig = null;
    renderAccuseDialog(st);
    return;
  }
  const { state: afterState } = await postAction({ spot: spotId });
  // 初回表示：資料ならモーダル、聞き込みならノベルパートを開く（全文は現場・バックログに出さない）
  if (afterState?.materials?.[spotId]) {
    openMaterialDialog(afterState.materials[spotId]);
    return;
  }
  if (afterState?.dialogues?.[spotId]) {
    startNovel(spotId, afterState.dialogues[spotId]);
    return;
  }
}

function closeDialog(id) {
  $(id).hidden = true;
}
for (const [btn, dlg] of [
  ["mail-close", "mail-dialog"],
  ["terminal-close", "terminal-dialog"],
  ["backup-close", "backup-dialog"],
  ["twofa-close", "twofa-dialog"],
  ["files-close", "files-dialog"],
  ["images-close", "images-dialog"],
  ["extract-close", "extract-dialog"],
  ["doc-close", "doc-dialog"],
  ["accuse-close", "accuse-dialog"],
  ["material-close", "material-dialog"],
]) {
  $(btn).addEventListener("click", () => closeDialog(dlg));
  $(dlg).addEventListener("click", (e) => {
    if (e.target === $(dlg)) closeDialog(dlg);
  });
}

$("mail-judge-btn").addEventListener("click", async () => {
  if (!selectedMailId) return;
  const { state, newest } = await postAction({ spot: "mail_judge", id: selectedMailId });
  $("mail-message").textContent = newest ? newest.text : "";
  if (state && state.judged) {
    window.GameSound?.play("correct");
    setTimeout(() => closeDialog("mail-dialog"), 1200);
  }
});

$("file-verdict-btn").addEventListener("click", async () => {
  if (!selectedFileId) return;
  const { state, newest } = await postAction({ spot: "file_verdict", id: selectedFileId });
  if (state && state.gameOver) {
    // MZドボン（#64）：モーダル側にコメントを出さず、まずモーダルを消す。
    // ゲームオーバーシナリオは「現場」の文言レイヤーで読ませる（告発と同じ形）。
    $("file-message").textContent = "";
    closeDialog("files-dialog");
    return;
  }
  $("file-message").textContent = newest ? newest.text : "";
  if (state && state.identified) {
    window.GameSound?.play("correct");
    setTimeout(() => closeDialog("files-dialog"), 1200);
  }
});

$("extract-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const answer = $("extract-answer").value.trim();
  if (!answer) {
    $("extract-message").textContent = "ローマ字（英字）で言葉を入力してね。";
    return;
  }
  const { state, newest } = await postAction({ spot: "extract", answer });
  if (state && state.extracted) {
    window.GameSound?.play("evidence");
    closeDialog("extract-dialog");
  } else {
    $("extract-message").textContent = newest ? newest.text : "照合できなかった。";
    $("extract-answer").select();
  }
});

$("terminal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const password = $("terminal-password").value;
  if (!password) {
    $("terminal-message").textContent = "パスワードを入力してね。";
    return;
  }
  const { state, newest } = await postAction({ spot: "terminal", password });
  if (state && state.loggedIn) {
    window.GameSound?.play("correct");
    closeDialog("terminal-dialog");
  } else {
    $("terminal-message").textContent = newest ? newest.text : "ログインできなかった。";
    $("terminal-password").select();
  }
});

$("backup-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const answer = $("backup-answer").value.trim();
  if (!answer) {
    $("backup-message").textContent = "復号した言葉を入力してね。";
    return;
  }
  const { state, newest } = await postAction({ spot: "backup", answer });
  if (state && state.backup?.decrypted) {
    window.GameSound?.play("evidence");
    closeDialog("backup-dialog");
  } else {
    $("backup-message").textContent = newest ? newest.text : "復号できなかった。";
    $("backup-answer").select();
  }
});

$("twofa-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $("twofa-code").value.trim();
  if (!/^\d{6}$/.test(code)) {
    $("twofa-message").textContent = "6桁の数字を入力してね。";
    return;
  }
  const { state, newest } = await postAction({ spot: "twofa", code });
  if (state && state.authDone) {
    window.GameSound?.play("correct");
    closeDialog("twofa-dialog");
  } else {
    $("twofa-message").textContent = newest ? newest.text : "認証できなかった。";
    $("twofa-code").select();
  }
});

// ---- 共通 ----

// デバッグパネル（?debug=1 かつサーバーで有効な時だけ表示される）
for (const b of document.querySelectorAll("[data-debug]")) {
  b.addEventListener("click", async () => {
    if (!sessionId) return;
    const command = b.dataset.debug;
    const mission = b.dataset.mission ?? latestState?.mission?.id;
    const res = await fetch(`/api/sessions/${sessionId}/debug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, mission }),
    });
    const state = res.ok ? await res.json() : null;
    await refresh(state);
    // 即解決・全事件解決は、読み終わり待ちを待たずにクリアの帯を出す（#58）
    if (command === "clear" || command === "clear-all") maybeRevealBanner(true, true);
    if (command === "report" && state?.debrief) location.hash = "report";
    else if (location.hash === "#report") { history.pushState(null, "", location.pathname + location.search); showRoom(); }
  });
}

async function postAction(action) {
  const res = await fetch(`/api/sessions/${sessionId}/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
  });
  const state = res.ok ? await res.json() : null;
  const newest = await refresh(state);
  return { state, newest };
}

// state と events 差分を /poll の1リクエストでまとめて取る（#77）。
// 従来は1.5秒ごとに /state と /events の2本（毎時約4,800回）だったが、
// 3秒ごとに1本（毎時1,200回）へ減らす。
async function refresh(knownState) {
  try {
    const res = await fetch(`/api/sessions/${sessionId}/poll?since=${lastSeq}`);
    if (!res.ok) throw new Error("poll failed");
    const data = await res.json();
    if (data.state) render(data.state);
    return processEvents(data);
  } catch {
    // 取得に失敗したら、アクション応答で分かっている state だけでも描画する。
    if (knownState) render(knownState);
    return null;
  }
}

const POLL_INTERVAL_MS = 3000;
let pollingStarted = false;

function startPolling() {
  if (pollingStarted) return;
  pollingStarted = true;
  refresh();
  // 非表示タブではポーリングを止め、再表示時に即時取得して再開する。
  if (!document.hidden) pollTimer = setInterval(refresh, POLL_INTERVAL_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      clearInterval(pollTimer);
      pollTimer = null;
    } else if (!pollTimer) {
      refresh();
      pollTimer = setInterval(refresh, POLL_INTERVAL_MS);
    }
  });
}
