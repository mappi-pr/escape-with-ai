// Worker のセッション配下ルーティング回帰テスト（#68）。
// 実行: node test/worker-session-route-test.mjs
// 外部から任意IDで /init できないこと、origin を汚染できないことを確認する。
import worker, { Session } from "../worker/worker.mjs";

let failures = 0;
function check(label, cond) {
  console.log(`${cond ? "ok" : "NG"} - ${label}`);
  if (!cond) failures += 1;
}

const SID = "0123456789ab";

function mockEnv() {
  const calls = { getByName: [], forwarded: [] };
  const env = {
    SESSION: {
      getByName(name) {
        calls.getByName.push(name);
        return {
          async fetch(req) {
            calls.forwarded.push(new URL(req.url));
            return new Response(JSON.stringify({ ok: true, name: "検証" }), {
              headers: { "Content-Type": "application/json" },
            });
          },
        };
      },
    },
    ASSETS: { fetch: async () => new Response("asset") },
  };
  return { env, calls };
}

async function call(env, path, init) {
  return worker.fetch(new Request(`https://game.example${path}`, init), env);
}

// 任意ID・正規形式IDのどちらでも、外部から /init は到達できない。
for (const path of ["/api/sessions/a/init", `/api/sessions/${SID}/init`]) {
  const { env, calls } = mockEnv();
  const res = await call(env, path, { method: "POST", body: JSON.stringify({ id: SID, name: "x" }) });
  check(`外部 ${path} は404`, res.status === 404);
  check(`外部 ${path} はDOへ転送されない`, calls.getByName.length === 0 && calls.forwarded.length === 0);
}

// 許可リスト外のサブパス・メソッドも転送されない。
for (const [path, method] of [
  [`/api/sessions/${SID}/unknown`, "GET"],
  [`/api/sessions/${SID}/state`, "POST"],
  [`/api/sessions/${SID}/action`, "GET"],
]) {
  const { env, calls } = mockEnv();
  const res = await call(env, path, { method });
  check(`${method} ${path} は404で転送されない`, res.status === 404 && calls.forwarded.length === 0);
}

// 公開エンドポイントは転送され、外部指定の origin は剥がされる。
{
  const { env, calls } = mockEnv();
  const res = await call(env, `/api/sessions/${SID}/state?origin=https://evil.example`);
  check("GET /state は転送される", res.status === 200 && calls.forwarded.length === 1);
  check(
    "転送時に origin が剥がされる",
    calls.forwarded[0]?.pathname === "/state" && !calls.forwarded[0]?.searchParams.has("origin")
  );
}
{
  const { env, calls } = mockEnv();
  const res = await call(env, `/api/sessions/${SID}/poll?since=0&origin=https://evil.example`);
  check("GET /poll は転送される", res.status === 200 && calls.forwarded.length === 1);
  check(
    "/poll でも origin が剥がされ since は残る",
    calls.forwarded[0]?.pathname === "/poll" &&
      !calls.forwarded[0]?.searchParams.has("origin") &&
      calls.forwarded[0]?.searchParams.get("since") === "0"
  );
}
{
  const { env, calls } = mockEnv();
  const res = await call(env, `/api/sessions/${SID}/ai/brief?origin=https://evil.example`);
  check(
    "GET /ai/brief でも origin が剥がされる",
    res.status === 200 && !calls.forwarded[0]?.searchParams.has("origin")
  );
}

// DO 側の多層防御: body.id の形式・DO名一致・origin 形式。
function mockSession(name) {
  const store = new Map();
  const ctx = {
    id: { name },
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => store.set(k, v),
    },
  };
  return new Session(ctx, {});
}

async function init(session, url, body) {
  return session.fetch(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

{
  const s = mockSession(SID);
  const res = await init(s, "https://session/init", { id: "a", name: "x" });
  check("不正な形式の body.id は400", res.status === 400 && !s.state);
}
{
  const s = mockSession(SID);
  const res = await init(s, "https://session/init", { id: "ffffffffffff", name: "x" });
  check("DO名と食い違う body.id は400", res.status === 400 && !s.state);
}
{
  const s = mockSession(SID);
  const res = await init(s, "https://session/init?origin=https://evil.example/path", {
    id: SID,
    name: "検証",
  });
  check("パス付き origin は保存されない", res.status === 200 && s.state?.origin === "");
}
{
  const s = mockSession(SID);
  const res = await init(s, "https://session/init?origin=https://game.example", {
    id: SID,
    name: "検証",
  });
  check("正規の origin は保存される", res.status === 200 && s.state?.origin === "https://game.example");
}

// DO の /poll は state と events 差分を1レスポンスで返す（#77）。
{
  const s = mockSession(SID);
  await init(s, "https://session/init?origin=https://game.example", { id: SID, name: "検証" });
  const res = await s.fetch(new Request("https://session/poll?since=0"));
  const data = await res.json();
  check(
    "GET /poll は state と events をまとめて返す",
    res.status === 200 &&
      data.state?.sessionId === SID &&
      Array.isArray(data.events) &&
      data.events.length > 0 &&
      data.lastSeq === s.state.seq
  );
  const res2 = await s.fetch(new Request(`https://session/poll?since=${s.state.seq}`));
  const data2 = await res2.json();
  check("/poll の差分取得は新しい events だけ返す", res2.status === 200 && data2.events.length === 0);
}

if (failures) {
  console.error(`\n${failures}件失敗`);
  process.exit(1);
}
console.log("\nALL PASS");
