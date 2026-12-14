// あすなろ探偵事務所 〜いつものAIと〜 — Cloudflare Workers 版
// 静的ファイル（public/）は Workers Static Assets、API はこの Worker が処理する。
// セッションは1つ = Durable Object 1個。状態は DO ストレージに保存する（再起動・再配置でも消えない）。
// ミッションロジック（mission.mjs）と招待プロンプト（prompt.mjs）は Node 版と共通。

import {
  createCaseState,
  guiView,
  applyAction,
  applyDebug,
  applyCelebrate,
  buildBrief,
  sceneKeyOf,
  sceneLabelOf,
  firstIntroEvents,
  currentWord,
  missionImagePng,
  eventKindForText,
} from "../server/casebook.mjs";
import { buildJoinPrompt, buildRejoinPrompt, isMobileUA } from "../server/prompt.mjs";
import { handleMcp } from "../server/mcp.mjs";

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    // 状態は毎回変わる。キャッシュされると「brief が更新されない」事故になるので no-store。
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function newSessionId() {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// デバッグモードの有効化可否。既定は無効（1.0.0）。環境変数 DEBUG_MODE=on の時だけ有効。
// それ以外では ?debug=1 でも有効化できない。
// 有効化したい時だけ DEBUG_MODE=on を明示する。
function debugEnabled(env) {
  return ["on", "true", "1", "yes"].includes(
    String(env?.DEBUG_MODE ?? "off").trim().toLowerCase()
  );
}

// 外部公開してよいセッション配下エンドポイント（サブパス → 許可メソッド）。
// /init は Worker 内部（セッション作成時）専用で、ここには入れない。
// 汎用転送のままだと、任意の予測可能なIDで外部からセッションを初期化できてしまう
// （セッション固定）。許可リストにないものは DO へ転送せず 404 にする。
const PUBLIC_SESSION_ROUTES = new Map([
  ["/state", ["GET"]],
  ["/events", ["GET"]],
  ["/poll", ["GET"]],
  ["/action", ["POST"]],
  ["/debug", ["POST"]],
  ["/ai/brief", ["GET", "POST"]],
  ["/ai/message", ["POST"]],
  ["/ai/celebrate", ["POST"]],
  ["/ai/celebrate-get", ["GET"]],
]);

function isPublicSessionRoute(sub, method) {
  if (/^\/images\/[a-z]+\.png$/.test(sub)) return method === "GET";
  return (PUBLIC_SESSION_ROUTES.get(sub) ?? []).includes(method);
}

// origin は http/https の origin そのもの（パス・クエリ・認証情報なし）だけ受け付ける。
// 外部リクエストの origin は転送前に剥がすので、ここに来るのは Worker 内部が
// 組み立てたものだけのはずだが、多層防御として形式も検証する。
function validOrigin(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.origin === value ? value : "";
  } catch {
    return "";
  }
}

export class Session {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.state = null; // { id, name, case, events, seq, createdAt }
    this.origin = "";
  }

  async load() {
    if (!this.state) {
      this.state = (await this.ctx.storage.get("state")) ?? null;
    }
    return this.state;
  }

  async save() {
    await this.ctx.storage.put("state", this.state);
  }

  pushEvent(kind, text, extra = {}) {
    this.state.seq += 1;
    this.state.events.push({ seq: this.state.seq, ts: Date.now(), kind, text, ...extra });
  }

  guiState() {
    const s = this.state;
    return { sessionId: s.id, name: s.name, ...guiView(s.case), debugEnabled: debugEnabled(this.env), lastSeq: s.seq };
  }

  aiBrief() {
    const s = this.state;
    const recent = s.events
      .slice(-10)
      .map((e) => `#${e.seq} [${e.kind}] ${e.text}`)
      .join("\n");
    const celebrateGetUrl = `${s.origin || this.origin}/api/sessions/${s.id}/ai/celebrate-get?word=${currentWord(s.case)}&text=（お祝いの言葉をURLエンコードしたもの）`;
    return buildBrief(s.case, recent, celebrateGetUrl);
  }

  async fetch(req) {
    const url = new URL(req.url);
    const sub = url.pathname; // DO 内部パス: /init /state /events /action /ai/brief /ai/message
    const originParam = validOrigin(url.searchParams.get("origin") ?? "");
    if (originParam) this.origin = originParam;

    if (sub === "/init" && req.method === "POST") {
      if (await this.load()) return json({ error: "already initialized" }, 409);
      const body = (await req.json().catch(() => ({}))) ?? {};
      const id = String(body.id ?? "");
      // セッションIDは Worker が生成する12桁hexのみ。DO名と食い違う初期化も拒否する。
      if (!/^[a-f0-9]{12}$/.test(id)) return json({ error: "invalid session id" }, 400);
      const doName = this.ctx.id?.name;
      if (doName && doName !== id) return json({ error: "session id mismatch" }, 400);
      const name = String(body.name ?? "").trim() || "プレイヤー";
      this.state = {
        id,
        name,
        origin: this.origin,
        case: createCaseState({ name, mobile: !!body.mobile }),
        events: [],
        seq: 0,
        createdAt: Date.now(),
      };
      this.pushEvent("scene", sceneLabelOf(this.state.case));
      for (const ev of firstIntroEvents()) this.pushEvent("intro", ev.text, { cast: ev.cast });
      this.pushEvent("game", `「${name}」さんが探偵事務所に加わった。相方のAIを待っている。`);
      await this.save();
      return json({ ok: true });
    }

    const s = await this.load();
    if (!s) return json({ error: "session not found" }, 404);

    if (sub === "/state" && req.method === "GET") return json(this.guiState());

    const imgMatch = sub.match(/^\/images\/([a-z]+)\.png$/);
    if (imgMatch && req.method === "GET") {
      const png = missionImagePng(s.case, imgMatch[1]);
      if (!png) return json({ error: "image not found or not opened" }, 404);
      return new Response(png, {
        headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
      });
    }

    if (sub === "/events" && req.method === "GET") {
      const since = Number(url.searchParams.get("since") ?? 0);
      return json({ events: s.events.filter((e) => e.seq > since), lastSeq: s.seq });
    }

    // GUIポーリング用: state と events 差分を1リクエストで返す（#77）。
    // /state・/events は brief・MCP・既存セッション互換のため残す。
    if (sub === "/poll" && req.method === "GET") {
      const since = Number(url.searchParams.get("since") ?? 0);
      return json({
        state: this.guiState(),
        events: s.events.filter((e) => e.seq > since),
        lastSeq: s.seq,
      });
    }

    if (sub === "/action" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const before = sceneKeyOf(s.case);
      const wasGameOver = !!guiView(s.case).gameOver;
      const texts = applyAction(s.case, body);
      const after = sceneKeyOf(s.case);
      if (body?.spot === "select_mission" && (after !== before || texts.length > 1)) {
        // 次の事件へ切り替わったら、相方が brief を取り直した時点で一度だけ画面に知らせる。
        // texts が複数なのは導入の配信（現在の事件の選び直しでも場面区切り＋導入で出す）
        s.pendingBriefNotice = guiView(s.case).mission?.title ?? "";
        this.pushEvent("scene", sceneLabelOf(this.state.case));
        texts.forEach((t, i) => this.pushEvent(i === 0 && texts.length > 1 ? "intro" : eventKindForText(t), t));
      } else {
        for (const t of texts) this.pushEvent(eventKindForText(t), t);
        if (after !== before) this.pushEvent("scene", sceneLabelOf(s.case));
        // ユイさん告発のゲームオーバーでは、相方の怒りをAI発言として最後に出す
        if (!wasGameOver && guiView(s.case).gameOver) this.pushEvent("ai", guiView(s.case).gameOverPartnerText);
      }
      await this.save();
      return json(this.guiState());
    }

    if (sub === "/debug" && req.method === "POST") {
      if (!debugEnabled(this.env)) return json({ error: "debug mode is disabled" }, 404);
      const body = await req.json().catch(() => ({}));
      const texts = applyDebug(s.case, body);
      this.pushEvent("scene", sceneLabelOf(s.case));
      for (const t of texts) this.pushEvent("game", t);
      await this.save();
      return json(this.guiState());
    }

    // brief は GET（curl -s）が正本。POST でも同じものを返す（画面のコピー用）。
    if (sub === "/ai/brief" && (req.method === "GET" || req.method === "POST")) {
      if (s.pendingBriefNotice) {
        const title = s.pendingBriefNotice;
        s.pendingBriefNotice = null;
        this.pushEvent("ai", `取り直したよ。「${title}」の事件だね。`);
        await this.save();
      }
      return new Response(this.aiBrief(), {
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (sub === "/ai/message" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const text = String(body.text ?? "").trim();
      if (!text) return json({ error: "text is required" }, 400);
      this.pushEvent("ai", text);
      await this.save();
      return json({ ok: true, seq: s.seq });
    }

    if (sub === "/ai/celebrate" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const r = applyCelebrate(s.case, body.word, body.text);
      if (!r.ok) return json({ ok: false, reason: r.reason }, 400);
      this.pushEvent("celebration", r.message);
      await this.save();
      return json({ ok: true, seq: s.seq });
    }

    // POST できない環境（web 閲覧のみのAI）向け：開くだけでお祝いが届く GET 版
    if (sub === "/ai/celebrate-get" && req.method === "GET") {
      const r = applyCelebrate(
        s.case,
        url.searchParams.get("word") ?? "",
        url.searchParams.get("text") ?? ""
      );
      if (r.ok) {
        this.pushEvent("celebration", r.message);
        await this.save();
      }
      return new Response(
        r.ok
          ? `お祝いがゲーム画面に届きました。${r.message}`
          : `お祝いを届けられませんでした（${r.reason}）`,
        {
          status: r.ok ? 200 : 400,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        }
      );
    }

    return json({ error: "unknown endpoint" }, 404);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (path === "/api/sessions" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const name = String(body.name ?? "").trim() || "プレイヤー";
      const id = newSessionId();
      const mobile = isMobileUA(req.headers.get("user-agent"));
      const stub = env.SESSION.getByName(id);
      const initRes = await stub.fetch(`https://session/init?origin=${encodeURIComponent(url.origin)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, name, mobile }),
      });
      if (!initRes.ok) return json({ error: "failed to create session" }, 500);
      const mcpRoot = `${url.origin}/mcp`;
      const joinPrompt = buildJoinPrompt({ baseUrl: url.origin, sessionId: id, name, mcpRoot, isMobile: mobile });
      return json({ sessionId: id, name, joinPrompt, mcpUrl: mcpRoot }, 201);
    }

    const m = path.match(/^\/api\/sessions\/([a-f0-9]{12})(\/.*)?$/);
    if (m) {
      // 再参加プロンプトは Worker 側で生成する（公開オリジンが必要なため）。
      if ((m[2] ?? "") === "/rejoin-prompt" && req.method === "GET") {
        const stub = env.SESSION.getByName(m[1]);
        const stateRes = await stub.fetch("https://session/state");
        if (!stateRes.ok) return json({ error: "session not found" }, 404);
        const st = await stateRes.json();
        const prompt = buildRejoinPrompt({
          baseUrl: url.origin,
          sessionId: m[1],
          name: st.name,
          mcpRoot: `${url.origin}/mcp`,
        });
        return json({ prompt });
      }
      const sub = m[2] ?? "/";
      // 許可リスト外（/init を含む）は DO へ転送しない。
      if (!isPublicSessionRoute(sub, req.method)) return json({ error: "not found" }, 404);
      const stub = env.SESSION.getByName(m[1]);
      const forwardUrl = new URL(`https://session${sub}${url.search}`);
      // origin は Worker 内部だけが決める。外部指定で brief 内URLを汚染させない。
      forwardUrl.searchParams.delete("origin");
      const forward = new Request(forwardUrl, req);
      return stub.fetch(forward);
    }

    // MCP（アプリ版 AI のカスタムコネクタ用）。操作は DO の既存エンドポイント経由。
    const opsForStub = (stub) => ({
      brief: async () => {
        const r = await stub.fetch(`https://session/ai/brief?origin=${encodeURIComponent(url.origin)}`);
        return r.ok ? r.text() : null;
      },
      events: async (since) => {
        const r = await stub.fetch(`https://session/events?since=${since}`);
        if (!r.ok) return null;
        const d = await r.json();
        return (
          d.events.map((e) => `#${e.seq} [${e.kind}] ${e.text}`).join("\n") ||
          "（新しい出来事はない）"
        );
      },
      postMessage: async (text) => {
        const r = await stub.fetch("https://session/ai/message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
        });
        return r.ok;
      },
      celebrate: async (word, text) => {
        const r = await stub.fetch("https://session/ai/celebrate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ word, text }),
        });
        if (r.ok) return { ok: true };
        const d = await r.json().catch(() => ({}));
        return { ok: false, reason: d.reason ?? "お祝いを届けられませんでした。" };
      },
    });
    const runMcp = async (resolve) => {
      const body = await req.json().catch(() => null);
      const { status, payload } = await handleMcp(body, resolve);
      if (payload === null) return new Response(null, { status });
      return json(payload, status);
    };

    // 常設エンドポイント（登録は一度だけ。セッションはツール引数で選ぶ）
    if (path === "/mcp" && req.method === "POST") {
      return runMcp(async (sid) => {
        if (!/^[a-f0-9]{12}$/.test(sid)) return null;
        return opsForStub(env.SESSION.getByName(sid));
      });
    }

    // セッション別エンドポイント（ID が一致するセッションだけ触れる）
    const mcpMatch = path.match(/^\/mcp\/([a-f0-9]{12})$/);
    if (mcpMatch && req.method === "POST") {
      const stub = env.SESSION.getByName(mcpMatch[1]);
      return runMcp(async (sid) => (sid === mcpMatch[1] ? opsForStub(stub) : null));
    }

    if (path.startsWith("/api/")) return json({ error: "not found" }, 404);

    // それ以外は静的アセット（public/）
    return env.ASSETS.fetch(req);
  },
};
