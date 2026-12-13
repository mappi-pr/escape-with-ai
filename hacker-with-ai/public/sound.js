// 音（BGM・効果音）#12
// 外部素材は使わず、Web Audioで全て合成する（オリジナル、ライセンス不要）。
// 理由: 公開リポジトリ＋静的配信に音声ファイルを置くと、フリー素材の
// 「再配布禁止」「音声ファイルへ容易にアクセス可能な状態での利用禁止」に
// 触れるおそれがあるため（OpenTracks音源利用ライセンス禁止事項7・8、
// 効果音ラボ利用規約「再配布禁止」を2026-12-13に確認）。
//
// 方針（Issue #12決定事項）:
// - BGMは場面で切り替える（日常／現場／緊張／解決）
// - 初期状態は音なし。音声ボタンでオンにでき、状態はlocalStorageに保存
// - 自動再生制限: AudioContextはユーザー操作（ボタン等）の後にだけ再開する
// - iPhone対策: Web Audioは既定でサイレントスイッチに消される（ambient）。
//   音を明示的にオンにした時だけ navigator.audioSession.type="playback"
//   （Safari 16.4+）にしてメディア側へ寄せ、オフで "auto" に戻す。
//   あわせて resume() の完了を待ってからBGM/SEを鳴らす（iOSでは
//   resume直後はまだ suspended/interrupted で、従来はオン直後の音が
//   捨てられ、BGMも極小音量＋緩いフェードで聞こえなかった）。
// - 画面を離れている間（visibilitychange）は一時停止する
(() => {
  const STORAGE_KEY = "sound-enabled";
  let enabled = false;
  try { enabled = localStorage.getItem(STORAGE_KEY) === "1"; } catch { /* 保存できなくても動く */ }

  let ctx = null;
  let master = null; // 全体の音量
  let bgmGain = null;
  let seGain = null;
  let scene = "office"; // office | field | tension | clear
  let bgmTimer = null;
  let nextBarAt = 0;
  let barIndex = 0;

  // 場面ごとのBGM: コード進行（MIDIノート番号の和音）＋テンポ。
  // 日常=明るいジャズ寄り、現場=落ち着いた短調、緊張=低く遅い、解決=長調。
  const SCENES = {
    office: {
      bpm: 92,
      chords: [[60, 64, 67, 71], [57, 60, 64, 67], [53, 57, 60, 64], [55, 59, 62, 65]],
      bass: [48, 45, 41, 43],
      melody: [72, 76, 74, 71, 69, 72, 74, 76],
      wave: "triangle",
      level: 0.16,
    },
    field: {
      bpm: 76,
      chords: [[57, 60, 64], [53, 57, 60], [55, 59, 62], [52, 55, 59]],
      bass: [45, 41, 43, 40],
      melody: [69, 72, 71, 67, 65, 69, 71, 72],
      wave: "sine",
      level: 0.14,
    },
    tension: {
      bpm: 60,
      chords: [[50, 53, 57], [49, 53, 56], [50, 53, 57], [46, 50, 53]],
      bass: [38, 37, 38, 34],
      melody: [62, 61, 62, 65, 62, 61, 58, 57],
      wave: "sine",
      level: 0.13,
    },
    clear: {
      bpm: 84,
      chords: [[60, 64, 67], [53, 57, 60], [57, 60, 64], [55, 59, 62]],
      bass: [48, 41, 45, 43],
      melody: [72, 76, 79, 76, 74, 72, 74, 76],
      wave: "triangle",
      level: 0.15,
    },
  };

  const freq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);

  // iPhoneのサイレントスイッチ対策（上記コメント参照）。
  // 音をオンにした操作の中で、AudioContext生成より前に呼ぶ。
  function claimPlaybackSession() {
    try {
      if ("audioSession" in navigator && navigator.audioSession.type !== "playback") {
        navigator.audioSession.type = "playback";
      }
    } catch { /* 未対応環境では従来通り */ }
  }
  function releasePlaybackSession() {
    try {
      if ("audioSession" in navigator) navigator.audioSession.type = "auto";
    } catch { /* 未対応環境では従来通り */ }
  }

  function ensureContext() {
    if (ctx) return true;
    claimPlaybackSession();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    bgmGain = ctx.createGain();
    bgmGain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 2400;
    bgmGain.connect(filter).connect(master);
    seGain = ctx.createGain();
    seGain.gain.value = 0.9;
    seGain.connect(master);
    return true;
  }

  let unlocked = false;
  // ユーザー操作の中で呼ぶ: 生成＋無音バッファ再生＋resume。
  // iOSは resume() が非同期で、完了前に鳴らした音は捨てられるため、
  // 呼び出し側は戻り値のPromise完了後に鳴らすこと。
  function unlock() {
    if (!ensureContext()) return Promise.resolve(false);
    claimPlaybackSession();
    if (!unlocked) {
      unlocked = true;
      try {
        const src = ctx.createBufferSource();
        src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
        src.connect(ctx.destination);
        src.start(0);
      } catch { /* 鳴らせなくても resume は試す */ }
    }
    if (ctx.state === "running") return Promise.resolve(true);
    // "suspended" だけでなく iOS の "interrupted"（着信・画面ロック後）も再開する
    return ctx.resume().then(() => ctx.state === "running").catch(() => false);
  }

  // 1音を鳴らす。type: oscillator波形、dur: 秒、vol: 最大音量
  function tone(midi, at, dur, vol, type = "sine", dest = seGain) {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq(midi);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(vol, at + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    osc.connect(g).connect(dest);
    osc.start(at);
    osc.stop(at + dur + 0.05);
  }

  // 紙をめくるような短いノイズ
  function paperNoise(at, dur = 0.12, vol = 0.05) {
    if (!ctx) return;
    const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buffer = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(900, at);
    filter.frequency.exponentialRampToValueAtTime(2400, at + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(filter).connect(g).connect(seGain);
    src.start(at);
  }

  // スタンプを押す重い一音（低いサイン＋ノイズの打撃）
  function stampThud(at) {
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, at);
    osc.frequency.exponentialRampToValueAtTime(55, at + 0.22);
    g.gain.setValueAtTime(0.32, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.28);
    osc.connect(g).connect(seGain);
    osc.start(at);
    osc.stop(at + 0.32);
    paperNoise(at, 0.05, 0.08);
  }

  // ---- BGMスケジューラ（小節単位で先読み予約） ----
  function scheduleBar(bar, at) {
    const s = SCENES[scene];
    const beat = 60 / s.bpm;
    const chord = s.chords[bar % s.chords.length];
    const bass = s.bass[bar % s.bass.length];
    // ベースは1拍目と3拍目、和音は小節いっぱい薄く、旋律は8分で控えめに
    tone(bass, at, beat * 1.8, 0.5, "sine", bgmGain);
    tone(bass + 7, at + beat * 2, beat * 1.8, 0.32, "sine", bgmGain);
    for (const note of chord) tone(note, at, beat * 4, 0.16, s.wave, bgmGain);
    for (let i = 0; i < 8; i++) {
      if ((bar + i) % 3 === 2) continue; // 間を空けて会話の邪魔をしない
      const note = s.melody[(bar * 2 + i) % s.melody.length];
      tone(note, at + (beat / 2) * i, beat * 0.9, 0.14, s.wave, bgmGain);
    }
    return beat * 4;
  }

  function bgmTick() {
    if (!ctx || !enabled) return;
    while (nextBarAt < ctx.currentTime + 0.6) {
      const dur = scheduleBar(barIndex, nextBarAt);
      nextBarAt += dur;
      barIndex += 1;
    }
  }

  let bgmStarting = false;
  function startBgm() {
    if (!enabled || !ensureContext()) return;
    if (ctx.state !== "running") {
      // resume完了前に小節を予約すると iOS で音が捨てられる／時刻がずれる。
      // 完了してから改めて開始する（多重起動は bgmStarting で防ぐ）。
      if (!bgmStarting) {
        bgmStarting = true;
        unlock().then((ok) => {
          bgmStarting = false;
          if (ok && enabled) startBgm();
        });
      }
      return;
    }
    const s = SCENES[scene];
    bgmGain.gain.cancelScheduledValues(ctx.currentTime);
    // オン直後に聞こえるよう、フェードは短く（従来 0.8 は数秒かかった）
    bgmGain.gain.setTargetAtTime(s.level, ctx.currentTime, 0.25);
    if (!bgmTimer) {
      nextBarAt = ctx.currentTime + 0.05;
      barIndex = 0;
      bgmTimer = setInterval(bgmTick, 200);
      bgmTick();
    }
  }

  function stopBgm() {
    if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; }
    if (ctx && bgmGain) {
      bgmGain.gain.cancelScheduledValues(ctx.currentTime);
      bgmGain.gain.setTargetAtTime(0, ctx.currentTime, 0.15);
    }
  }

  // 場面切り替え。次の小節から新しい進行になり、音量も場面に合わせる。
  function setScene(next) {
    if (!SCENES[next] || next === scene) {
      if (enabled && ctx && !bgmTimer) startBgm();
      return;
    }
    scene = next;
    barIndex = 0;
    if (enabled && ctx && bgmGain) {
      if (ctx.state === "running") {
        bgmGain.gain.setTargetAtTime(SCENES[scene].level, ctx.currentTime, 0.25);
      }
      if (!bgmTimer) startBgm();
    }
  }

  // ---- 効果音 ----
  const SE = {
    page() { const t = ctx.currentTime; paperNoise(t, 0.1, 0.08); tone(88, t, 0.06, 0.05, "sine"); },
    decide() { tone(76, ctx.currentTime, 0.09, 0.14, "triangle"); },
    cancel() { tone(64, ctx.currentTime, 0.1, 0.11, "triangle"); },
    interview() {
      const t = ctx.currentTime;
      paperNoise(t, 0.16, 0.1);
      tone(79, t + 0.05, 0.25, 0.11, "sine");
      tone(84, t + 0.14, 0.3, 0.09, "sine");
    },
    evidence() {
      const t = ctx.currentTime;
      [76, 81, 88].forEach((n, i) => tone(n, t + i * 0.07, 0.3, 0.11, "sine"));
    },
    correct() {
      const t = ctx.currentTime;
      tone(72, t, 0.18, 0.15, "triangle");
      tone(79, t + 0.11, 0.32, 0.15, "triangle");
    },
    wrong() {
      const t = ctx.currentTime;
      tone(62, t, 0.16, 0.11, "sine");
      tone(58, t + 0.12, 0.24, 0.11, "sine");
    },
    resolve() {
      // 短いファンファーレ＋スタンプ
      const t = ctx.currentTime;
      stampThud(t);
      [60, 64, 67, 72].forEach((n, i) => tone(n, t + 0.08 + i * 0.13, 0.55, 0.16, "triangle"));
      [67, 72, 76].forEach((n) => tone(n, t + 0.62, 0.9, 0.14, "triangle"));
    },
    gameover() {
      const t = ctx.currentTime;
      stampThud(t);
      [57, 53, 50, 45].forEach((n, i) => tone(n, t + 0.1 + i * 0.22, 0.6, 0.14, "sine"));
    },
    badend() {
      const t = ctx.currentTime;
      stampThud(t);
      tone(62, t + 0.1, 0.4, 0.13, "sine");
      tone(58, t + 0.34, 0.7, 0.13, "sine");
    },
    partner() {
      const t = ctx.currentTime;
      tone(84, t, 0.14, 0.1, "sine");
      tone(79, t + 0.12, 0.2, 0.1, "sine");
    },
    accuse() { stampThud(ctx.currentTime); },
  };

  function play(name) {
    if (!enabled || !SE[name] || !ctx) return;
    // ctx が無い＝まだユーザー操作で初期化されていない。操作外で
    // 生成すると iOS でロックされたままになるため、ここでは作らない。
    if (ctx.state === "running") { SE[name](); return; }
    // 操作直後で resume 待ちの場合は、完了してから鳴らす。
    // ただし古い効果音が後から鳴らないよう、1秒以内のものだけ。
    const at = Date.now();
    unlock().then((ok) => {
      if (ok && enabled && Date.now() - at < 1000) SE[name]();
    });
  }

  function setEnabled(next) {
    enabled = !!next;
    try { localStorage.setItem(STORAGE_KEY, enabled ? "1" : "0"); } catch { /* 保存できなくても動く */ }
    if (enabled) {
      // このクリックの中でセッション確保＋生成＋resumeし、完了後に鳴らす。
      // 従来は resume完了前に play("decide") が捨てられていた。
      unlock().then((ok) => {
        if (!ok || !enabled) return;
        startBgm();
        SE.decide();
      });
    } else {
      stopBgm();
      releasePlaybackSession();
    }
    updateButton();
  }

  function updateButton() {
    const btn = document.getElementById("sound-toggle");
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(enabled));
    const label = enabled ? "音をオフにする" : "音をオンにする";
    btn.setAttribute("aria-label", label);
    btn.title = label;
    btn.classList.toggle("is-on", enabled);
    const waves = btn.querySelector(".sound-waves");
    const slash = btn.querySelector(".sound-slash");
    if (waves) waves.style.display = enabled ? "" : "none";
    if (slash) slash.style.display = enabled ? "none" : "";
  }

  // 前回オンだった場合も、最初のユーザー操作までは鳴らさない（自動再生制限）。
  document.addEventListener("pointerdown", () => {
    if (enabled && (!ctx || ctx.state !== "running" || !bgmTimer)) startBgm();
  }, { passive: true });

  // チャット往復で画面を離れている間は止める
  document.addEventListener("visibilitychange", () => {
    if (!ctx) return;
    if (document.hidden) {
      stopBgm();
      ctx.suspend();
    } else if (enabled) {
      // 復帰直後は interrupted のことがある。startBgm が resume を待つ。
      // 操作なしで再開できない環境では次の pointerdown で再開する。
      startBgm();
    }
  });

  document.addEventListener("DOMContentLoaded", updateButton);
  updateButton();

  window.GameSound = {
    play,
    setScene,
    setEnabled,
    toggle: () => setEnabled(!enabled),
    get enabled() { return enabled; },
    get state() { return ctx ? ctx.state : "none"; },
    get scene() { return scene; },
  };
})();
