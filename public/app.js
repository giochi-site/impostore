(() => {
  "use strict";

  const SESSION_KEY = "impostore:session";
  const NAME_KEY = "impostore:name";
  const POLL_MS = 1500;
  const $ = (id) => document.getElementById(id);

  let session = loadSession(); // { code, playerId, token }
  let state = null;            // ultima vista ricevuta dal server
  let clockOffset = 0;         // serverNow - Date.now()
  let pollTimer = null;
  let busy = false;

  function loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
  }
  function saveSession(s) {
    session = s;
    if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    else localStorage.removeItem(SESSION_KEY);
  }

  // ---------- API ----------
  async function api(method, payload) {
    const opts = { method, headers: { "Content-Type": "application/json" } };
    let url = "/api/room";
    if (method === "GET") url += "?" + new URLSearchParams(payload);
    else opts.body = JSON.stringify(payload);
    const r = await fetch(url, opts);
    const data = await r.json().catch(() => ({ error: "Risposta non valida dal server." }));
    if (!r.ok) {
      const err = new Error(data.error || "Errore");
      err.status = r.status;
      throw err;
    }
    return data;
  }

  async function action(name, args = {}) {
    if (busy) return;
    busy = true;
    try {
      const v = await api("POST", { ...session, action: name, ...args });
      apply(v);
    } catch (e) {
      handleError(e);
    } finally {
      busy = false;
    }
  }

  function handleError(e) {
    if ([403, 404, 410].includes(e.status) && session) {
      stopPolling();
      saveSession(null);
      state = null;
      show("home");
    }
    toast(e.message || "Errore di connessione.");
  }

  // ---------- Polling ----------
  function startPolling() {
    stopPolling();
    const tick = async () => {
      if (!session) return;
      try {
        const v = await api("GET", { ...session, since: state ? state.v : 0 });
        if (v.unchanged) clockOffset = v.serverNow - Date.now();
        else apply(v);
      } catch (e) {
        if ([403, 404, 410].includes(e.status)) return handleError(e);
        // errori di rete temporanei: riprova al prossimo giro
      }
      pollTimer = setTimeout(tick, document.hidden ? POLL_MS * 3 : POLL_MS);
    };
    tick();
  }
  function stopPolling() { clearTimeout(pollTimer); pollTimer = null; }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && session) startPolling(); });

  // ---------- Rendering ----------
  function show(screen) {
    const el = $("screen-" + screen);
    if (el.classList.contains("active")) return;
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    el.classList.add("active");
    window.scrollTo(0, 0);
  }

  const nameOf = (id) => (state.players.find((p) => p.id === id) || { name: "?" }).name;
  const isHost = () => state.hostId === state.me;
  const toggle = (id, visible) => $(id).classList.toggle("hidden", !visible);

  function apply(v) {
    if (state && v.code === state.code && v.v < state.v) return; // risposta vecchia arrivata in ritardo
    const prev = state;
    state = v;
    clockOffset = v.serverNow - Date.now();
    if (prev && prev.round !== v.round) {
      $("role-card").classList.add("covered");
      $("guess-input").value = "";
    }
    if (v.phase === "lobby") renderLobby();
    else if (v.phase === "playing") renderPlaying();
    else if (v.phase === "voting") renderVoting();
    else if (v.phase === "guessing") renderGuessing();
    else if (v.phase === "result") renderResult();
  }

  function renderPlayerList(ul, { kick = false, extra } = {}) {
    ul.innerHTML = "";
    state.players.forEach((p) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.className = "pname";
      name.textContent = p.name;
      li.appendChild(name);
      if (p.id === state.hostId) li.appendChild(tag("host", "👑"));
      if (p.id === state.me) li.appendChild(tag("you", "tu"));
      if (extra) extra(li, p);
      if (kick && p.id !== state.me) {
        const b = document.createElement("button");
        b.className = "kick";
        b.textContent = "×";
        b.title = "Rimuovi " + p.name;
        b.onclick = () => { if (confirm(`Rimuovere ${p.name}?`)) action("kick", { targetId: p.id }); };
        li.appendChild(b);
      }
      ul.appendChild(li);
    });
  }
  function tag(cls, text) {
    const s = document.createElement("span");
    s.className = "tag " + cls;
    s.textContent = text;
    return s;
  }

  function renderLobby() {
    const host = isHost();
    $("lobby-code").textContent = state.code;
    $("lobby-count").textContent = state.players.length;
    renderPlayerList($("lobby-players"), { kick: host });
    const missing = 3 - state.players.length;
    $("lobby-hint").textContent = missing > 0
      ? `Servono almeno 3 giocatori (ne mancano ${missing}). Condividi il codice!`
      : "Tutti dentro? Si può iniziare.";

    const s = state.settings;
    toggle("host-settings", host);
    toggle("guest-settings", !host);
    toggle("btn-start", host);
    toggle("lobby-wait", !host);
    $("host-name").textContent = nameOf(state.hostId);
    $("btn-start").disabled = state.players.length < 3;

    if (host) {
      $("set-impostors").textContent = s.impostors;
      $("set-timer").textContent = s.timer;
      $("set-hint").checked = s.hintCategory;
      const chips = $("set-categories");
      chips.innerHTML = "";
      state.allCategories.forEach((cat) => {
        const b = document.createElement("button");
        b.type = "button";
        const on = s.categories.includes(cat);
        b.className = "chip" + (on ? " on" : "");
        b.textContent = cat;
        b.onclick = () => {
          const cats = on ? s.categories.filter((c) => c !== cat) : [...s.categories, cat];
          if (cats.length) action("settings", { settings: { categories: cats } });
        };
        chips.appendChild(b);
      });
    } else {
      $("guest-settings-text").textContent =
        `${s.impostors} impostor${s.impostors > 1 ? "i" : "e"} · ` +
        (s.timer ? `timer ${s.timer} min` : "senza timer") + " · " +
        (s.hintCategory ? "l'impostore vede la categoria" : "l'impostore non vede la categoria") +
        ` · ${s.categories.length} categorie`;
    }
    show("lobby");
  }

  function renderPlaying() {
    const g = state.game;
    $("play-round").textContent = `Round ${state.round}`;
    toggle("play-spectator", !g.inGame);
    toggle("play-active", g.inGame);
    toggle("btn-to-vote", isHost());
    toggle("play-wait", !isHost());

    if (g.inGame) {
      const card = $("role-card");
      const imp = g.role === "impostore";
      card.classList.toggle("impostor", imp);
      if (imp) {
        $("role-label").textContent = "Il tuo ruolo";
        $("role-word").textContent = "Sei l'IMPOSTORE 🤫";
        $("role-sub").textContent = (g.category ? `Categoria: ${g.category}. ` : "") +
          (g.impostorCount > 1 ? `Ci sono ${g.impostorCount} impostori. ` : "") + "Bluffa e scopri la parola!";
      } else {
        $("role-label").textContent = "La parola segreta è";
        $("role-word").textContent = g.word;
        $("role-sub").textContent = `Categoria: ${g.category}`;
      }
    }
    renderTurn();
    updateTimer();
    show("playing");
  }

  let lastBuzzTurn = null;
  function renderTurn() {
    const g = state.game;
    const n = g.order.length;
    if (!n) return;
    const pos = g.turn % n;
    const giro = Math.floor(g.turn / n) + 1;
    const speaker = g.order[pos];
    const mine = speaker === state.me;
    const banner = $("turn-banner");
    banner.classList.toggle("mine", mine);
    $("turn-label").textContent = `Giro ${giro} · ${mine ? "è il tuo turno!" : "ora parla"}`;
    $("turn-name").textContent = mine ? "🎤 Tocca a TE!" : `🎤 ${nameOf(speaker)}`;
    const next = $("btn-next-turn");
    toggle("btn-next-turn", mine || isHost());
    next.textContent = mine ? "Fatto, ho detto la mia parola ✓" : `Passa al prossimo (salta ${nameOf(speaker)})`;
    next.classList.toggle("btn-primary", mine);
    next.classList.toggle("btn-ghost", !mine);

    const key = `${state.round}:${g.turn}`;
    if (mine && lastBuzzTurn !== key && navigator.vibrate) navigator.vibrate(200);
    lastBuzzTurn = key;

    const ol = $("turn-order");
    ol.innerHTML = "";
    g.order.forEach((id, i) => {
      const li = document.createElement("li");
      li.className = i < pos ? "done" : i === pos ? "current" : "";
      li.textContent = nameOf(id) + (id === state.me ? " (tu)" : "");
      if (i < pos) li.appendChild(tag("ok", "✓"));
      if (i === pos) li.appendChild(tag("now", "sta parlando"));
      ol.appendChild(li);
    });
  }

  function updateTimer() {
    const g = state && state.game;
    const active = state && state.phase === "playing" && g && g.timerEnd;
    toggle("timer", Boolean(active));
    if (!active) return;
    const left = Math.max(0, Math.round((g.timerEnd - (Date.now() + clockOffset)) / 1000));
    $("timer-display").textContent = left === 0 ? "Tempo!" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    $("timer").classList.toggle("ending", left <= 10);
    if (left === 0 && buzzedRound !== state.round) {
      buzzedRound = state.round;
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
    }
  }
  let buzzedRound = 0;
  setInterval(updateTimer, 250);

  function renderVoting() {
    const g = state.game;
    const total = g.participants.length;
    $("vote-status").textContent = `${g.voted.length} di ${total} hanno votato`;
    const ul = $("vote-list");
    ul.innerHTML = "";
    if (g.inGame) {
      g.participants.filter((id) => id !== state.me).forEach((id) => {
        const li = document.createElement("li");
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = nameOf(id);
        b.className = g.myVote === id ? "selected" : "";
        if (g.voted.includes(id)) b.appendChild(tag("voted", "✓ ha votato"));
        b.onclick = () => action("vote", { targetId: id });
        li.appendChild(b);
        ul.appendChild(li);
      });
      $("vote-mine").textContent = g.myVote
        ? `Hai votato ${nameOf(g.myVote)}. Puoi cambiare idea finché non votano tutti.`
        : "Tocca il giocatore che secondo te è l'impostore.";
    } else {
      $("vote-mine").textContent = "Stai guardando: entrerai nel prossimo round.";
    }
    toggle("btn-force", isHost());
    show("voting");
  }

  function renderGuessing() {
    const g = state.game;
    const me = g.eliminatedId === state.me;
    $("guess-title").textContent = me ? "Ti hanno scoperto!" : `${nameOf(g.eliminatedId)} è l'impostore!`;
    toggle("guess-form-wrap", me);
    toggle("guess-wait", !me);
    toggle("btn-skip-guess", isHost() && !me);
    show("guessing");
  }

  function renderResult() {
    const g = state.game;
    const imps = g.impostors.map(nameOf).join(" e ");
    const iWon = g.inGame && ((g.winner === "civili") === (g.role === "civile"));
    const plural = g.impostors.length > 1;
    const texts = {
      tie: ["🤷", "Pareggio: vince l'impostore!", `Nessuno è stato eliminato. ${plural ? "Gli impostori erano" : "L'impostore era"} ${imps}.`],
      wrong: ["😈", "Vince l'impostore!", `${nameOf(g.eliminatedId)} era innocente. ${plural ? "Gli impostori erano" : "L'impostore era"} ${imps}.`],
      guessed: ["🤯", "Colpo di scena!", `${nameOf(g.eliminatedId)} è stato scoperto, ma ha indovinato la parola ("${g.guess}"): vince l'impostore!`],
      caught: ["🏆", "Vincono i civili!", `${nameOf(g.eliminatedId)} era l'impostore` + (g.guess ? ` e ha provato con "${g.guess}".` : ".") + (plural ? ` Impostori: ${imps}.` : "")],
    };
    const [emoji, title, text] = texts[g.reason] || texts.caught;
    $("result-emoji").textContent = emoji;
    $("result-title").textContent = g.inGame ? `${title} ${iWon ? "Hai vinto 🎉" : "Hai perso"}` : title;
    $("result-text").textContent = text;
    $("result-word").textContent = g.word;
    $("result-category").textContent = `Categoria: ${g.category}`;

    renderPlayerList($("result-votes"), {
      extra(li, p) {
        if (!g.participants.includes(p.id)) return;
        if (g.impostors.includes(p.id)) li.appendChild(tag("imp", "impostore"));
        const target = g.votes[p.id];
        const v = document.createElement("span");
        v.className = "vote-arrow";
        v.textContent = target ? `→ ${nameOf(target)}` : "→ non ha votato";
        li.appendChild(v);
      },
    });

    const ol = $("score-list");
    ol.innerHTML = "";
    [...state.players].sort((a, b) => b.score - a.score).forEach((p) => {
      const li = document.createElement("li");
      li.textContent = p.name + (p.id === state.me ? " (tu)" : "");
      const s = document.createElement("span");
      s.textContent = p.score;
      li.appendChild(s);
      ol.appendChild(li);
    });

    const host = isHost();
    toggle("btn-again", host);
    toggle("btn-lobby", host);
    toggle("btn-reset-scores", host);
    toggle("result-wait", !host);
    $("btn-again").disabled = state.players.length < 3;
    show("result");
  }

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 3500);
  }

  // ---------- Eventi ----------
  function getName() {
    const name = $("home-name").value.trim();
    if (!name) { toast("Inserisci il tuo nome."); $("home-name").focus(); return null; }
    localStorage.setItem(NAME_KEY, name);
    return name;
  }

  async function enter(payload) {
    if (busy) return;
    busy = true;
    try {
      const s = await api("POST", payload);
      saveSession(s);
      history.replaceState(null, "", location.pathname);
      state = null;
      startPolling();
    } catch (e) {
      toast(e.message);
    } finally {
      busy = false;
    }
  }

  $("btn-create").onclick = () => {
    const name = getName();
    if (name) enter({ action: "create", name });
  };
  $("join-form").onsubmit = (e) => {
    e.preventDefault();
    const name = getName();
    const code = $("home-code").value.trim().toUpperCase();
    if (!name) return;
    if (code.length !== 4) { toast("Il codice stanza è di 4 lettere."); return; }
    enter({ action: "join", name, code });
  };
  $("home-code").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, ""); });

  $("btn-share").onclick = async () => {
    const url = `${location.origin}${location.pathname}?stanza=${state.code}`;
    const text = `Gioca a Impostore con me! Codice stanza: ${state.code}`;
    if (navigator.share) {
      try { await navigator.share({ title: "Impostore", text, url }); } catch { /* annullato */ }
    } else {
      try { await navigator.clipboard.writeText(url); toast("Link copiato!"); }
      catch { toast(url); }
    }
  };

  document.querySelectorAll(".btn-step").forEach((b) => {
    b.onclick = () => {
      const key = b.dataset.setting;
      action("settings", { settings: { [key]: state.settings[key] + Number(b.dataset.step) } });
    };
  });
  $("set-hint").onchange = (e) => action("settings", { settings: { hintCategory: e.target.checked } });

  $("btn-start").onclick = () => action("start");
  $("btn-again").onclick = () => action("start");
  $("btn-lobby").onclick = () => action("backToLobby");
  $("btn-next-turn").onclick = () => action("nextTurn", { turn: state.game.turn });
  $("btn-to-vote").onclick = () => action("toVote");
  $("btn-force").onclick = () => { if (confirm("Chiudere la votazione con i voti attuali?")) action("forceResolve"); };
  $("btn-skip-guess").onclick = () => action("skipGuess");
  $("btn-reset-scores").onclick = () => { if (confirm("Azzerare la classifica?")) action("resetScores"); };
  $("role-card").onclick = () => $("role-card").classList.toggle("covered");
  $("guess-form").onsubmit = (e) => {
    e.preventDefault();
    const word = $("guess-input").value.trim();
    if (word) action("guess", { word });
  };

  document.querySelectorAll(".btn-leave").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Vuoi uscire dalla stanza?")) return;
      try { await api("POST", { ...session, action: "leave" }); } catch { /* ignora */ }
      stopPolling();
      saveSession(null);
      state = null;
      show("home");
    };
  });

  // ---------- Avvio ----------
  $("home-name").value = localStorage.getItem(NAME_KEY) || "";
  const invite = new URLSearchParams(location.search).get("stanza");
  if (invite) $("home-code").value = invite.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);

  if (session && (!invite || invite.toUpperCase() === session.code)) {
    startPolling();
  } else if (invite) {
    if (session) saveSession(null);
    ($("home-name").value ? $("home-code") : $("home-name")).focus();
  }
})();
