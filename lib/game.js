import { randomBytes, randomInt } from "node:crypto";
import { CATEGORIE } from "./words.js";
import { store, updateRoom, createRoom, HttpError } from "./store.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // niente I/O per evitare confusione con 1/0
const MAX_PLAYERS = 16;
const MIN_PLAYERS = 3;

const newId = () => randomBytes(6).toString("hex");
const newToken = () => randomBytes(16).toString("hex");
const pick = (arr) => arr[randomInt(arr.length)];
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cleanName(name) {
  const n = String(name || "").trim().replace(/\s+/g, " ").slice(0, 20);
  if (!n) throw new HttpError(400, "Inserisci un nome.");
  return n;
}

export function cleanCode(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{4}$/.test(c)) throw new HttpError(400, "Il codice stanza è di 4 lettere.");
  return c;
}

const normalize = (s) =>
  String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

const maxImpostors = (n) => Math.max(1, Math.floor((n - 1) / 2));

function clampSettings(s, playerCount) {
  const all = Object.keys(CATEGORIE);
  const cats = Array.isArray(s.categories) ? s.categories.filter((c) => all.includes(c)) : all;
  return {
    impostors: Math.min(Math.max(1, Math.round(Number(s.impostors) || 1)), Math.max(1, maxImpostors(playerCount))),
    timer: Math.min(Math.max(0, Math.round(Number(s.timer) || 0)), 15),
    hintCategory: s.hintCategory !== false,
    categories: cats.length ? cats : all,
  };
}

function findPlayer(room, playerId, token) {
  const p = room.players.find((x) => x.id === playerId);
  if (!p || p.token !== token) throw new HttpError(403, "Non fai parte di questa stanza.");
  return p;
}
function requireHost(room, player) {
  if (room.hostId !== player.id) throw new HttpError(403, "Solo chi ha creato la stanza può farlo.");
}
function requirePhase(room, ...phases) {
  if (!phases.includes(room.phase)) throw new HttpError(409, "Azione non disponibile in questo momento.");
}

// ---------- Creazione / ingresso ----------

export async function create({ name }) {
  const player = { id: newId(), token: newToken(), name: cleanName(name), score: 0 };
  for (let i = 0; i < 20; i++) {
    const code = Array.from({ length: 4 }, () => pick([...CODE_ALPHABET])).join("");
    const room = {
      code,
      hostId: player.id,
      players: [player],
      settings: clampSettings({ impostors: 1, timer: 3, hintCategory: true }, 3),
      phase: "lobby",
      round: 0,
      game: null,
      lastWords: [],
    };
    if (await createRoom(code, room)) return { code, playerId: player.id, token: player.token };
  }
  throw new HttpError(503, "Impossibile creare la stanza, riprova.");
}

export async function join({ code, name }) {
  code = cleanCode(code);
  name = cleanName(name);
  const { result } = await updateRoom(code, (room) => {
    if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, "C'è già un giocatore con questo nome.");
    if (room.players.length >= MAX_PLAYERS) throw new HttpError(409, "La stanza è piena.");
    const player = { id: newId(), token: newToken(), name, score: 0 };
    room.players.push(player);
    return { code, playerId: player.id, token: player.token };
  });
  return result;
}

// ---------- Azioni in stanza ----------

const actions = {
  leave(room, me) {
    room.players = room.players.filter((p) => p.id !== me.id);
    if (room.game) {
      const g = room.game;
      g.participants = g.participants.filter((id) => id !== me.id);
      delete g.votes[me.id];
      removeFromOrder(g, me.id);
    }
    if (room.hostId === me.id && room.players.length) room.hostId = room.players[0].id;
    if (room.phase === "voting") maybeResolve(room);
  },

  kick(room, me, { targetId }) {
    requireHost(room, me);
    if (targetId === me.id) throw new HttpError(400, "Non puoi espellere te stesso.");
    const target = room.players.find((p) => p.id === targetId);
    if (target) actions.leave(room, target);
  },

  settings(room, me, { settings }) {
    requireHost(room, me);
    requirePhase(room, "lobby", "result");
    room.settings = clampSettings({ ...room.settings, ...settings }, room.players.length);
  },

  start(room, me) {
    requireHost(room, me);
    requirePhase(room, "lobby", "result");
    if (room.players.length < MIN_PLAYERS) throw new HttpError(409, `Servono almeno ${MIN_PLAYERS} giocatori.`);
    const s = (room.settings = clampSettings(room.settings, room.players.length));
    const category = pick(s.categories);
    const fresh = CATEGORIE[category].filter((w) => !room.lastWords.includes(w));
    const word = pick(fresh.length ? fresh : CATEGORIE[category]);
    room.lastWords = [word, ...room.lastWords].slice(0, 30);

    const participants = room.players.map((p) => p.id);
    const impostors = shuffle(participants).slice(0, s.impostors);
    const civilians = participants.filter((id) => !impostors.includes(id));
    // Ordine di parola: inizia un civile (per non mettere l'impostore subito in difficoltà), poi a caso.
    const first = pick(civilians);
    const order = [first, ...shuffle(participants.filter((id) => id !== first))];
    room.round += 1;
    room.phase = "playing";
    room.game = {
      category,
      word,
      participants,
      impostors,
      order,
      turn: 0, // contatore dei turni: chi parla = order[turn % order.length], giro = floor(turn / length) + 1
      timerEnd: s.timer > 0 ? Date.now() + s.timer * 60_000 : null,
      votes: {},
      eliminatedId: null,
      tie: false,
      guess: null,
      winner: null,
    };
  },

  nextTurn(room, me, { turn }) {
    requirePhase(room, "playing");
    const g = room.game;
    if (!g.order.length) return;
    // Ignora doppi tocchi: si avanza solo se il client conosceva il turno attuale.
    if (turn !== undefined && Number(turn) !== g.turn) return;
    const speaker = g.order[g.turn % g.order.length];
    if (me.id !== speaker && room.hostId !== me.id) throw new HttpError(403, "Non è il tuo turno.");
    g.turn += 1;
  },

  toVote(room, me) {
    requireHost(room, me);
    requirePhase(room, "playing");
    room.phase = "voting";
  },

  vote(room, me, { targetId }) {
    requirePhase(room, "voting");
    const g = room.game;
    if (!g.participants.includes(me.id)) throw new HttpError(403, "Non partecipi a questo round.");
    if (!g.participants.includes(targetId)) throw new HttpError(400, "Giocatore non valido.");
    if (targetId === me.id) throw new HttpError(400, "Non puoi votare te stesso.");
    g.votes[me.id] = targetId;
    maybeResolve(room);
  },

  forceResolve(room, me) {
    requireHost(room, me);
    requirePhase(room, "voting");
    resolve(room);
  },

  guess(room, me, { word }) {
    requirePhase(room, "guessing");
    const g = room.game;
    if (me.id !== g.eliminatedId) throw new HttpError(403, "Solo l'impostore scoperto può tentare.");
    g.guess = String(word || "").trim().slice(0, 40);
    const ok = g.guess && normalize(g.guess) === normalize(g.word);
    finish(room, ok ? "impostore" : "civili", ok ? "guessed" : "caught");
  },

  skipGuess(room, me) {
    requireHost(room, me);
    requirePhase(room, "guessing");
    finish(room, "civili", "caught");
  },

  backToLobby(room, me) {
    requireHost(room, me);
    room.phase = "lobby";
    room.game = null;
  },
};

function removeFromOrder(g, id) {
  const idx = g.order.indexOf(id);
  if (idx === -1) return;
  const len = g.order.length;
  const giro = Math.floor(g.turn / len);
  let pos = g.turn % len;
  g.order.splice(idx, 1);
  if (!g.order.length) { g.turn = 0; return; }
  if (idx < pos) pos -= 1;              // chi è uscito aveva già parlato in questo giro
  if (pos >= g.order.length) { pos = 0; g.turn = (giro + 1) * g.order.length; return; }
  g.turn = giro * g.order.length + pos; // se usciva chi parlava, ora tocca al successivo
}

function maybeResolve(room) {
  const g = room.game;
  if (g.participants.length && g.participants.every((id) => g.votes[id])) resolve(room);
}

function resolve(room) {
  const g = room.game;
  const tally = {};
  Object.values(g.votes).forEach((t) => { tally[t] = (tally[t] || 0) + 1; });
  const max = Math.max(0, ...Object.values(tally));
  const top = Object.keys(tally).filter((id) => tally[id] === max);
  if (top.length !== 1) {
    g.tie = true;
    return finish(room, "impostore", "tie");
  }
  g.eliminatedId = top[0];
  if (g.impostors.includes(g.eliminatedId)) {
    room.phase = "guessing";
  } else {
    finish(room, "impostore", "wrong");
  }
}

function finish(room, winner, reason) {
  const g = room.game;
  g.winner = winner;
  g.reason = reason;
  room.phase = "result";
  for (const p of room.players) {
    if (!g.participants.includes(p.id)) continue;
    const isImp = g.impostors.includes(p.id);
    if (winner === "civili" && !isImp) p.score += 1;
    if (winner === "impostore" && isImp) p.score += 2;
  }
}

export async function act({ code, playerId, token, action, ...args }) {
  code = cleanCode(code);
  if (action === "resetScores") args = {};
  const fn = action === "resetScores"
    ? (room, me) => { requireHost(room, me); room.players.forEach((p) => (p.score = 0)); }
    : actions[action];
  if (!fn) throw new HttpError(400, "Azione sconosciuta.");
  const { room } = await updateRoom(code, (room) => {
    const me = findPlayer(room, playerId, token);
    fn(room, me, args);
  });
  return view(room, playerId);
}

export async function getState({ code, playerId, token, since }) {
  code = cleanCode(code);
  const room = await store.get(code);
  if (!room) throw new HttpError(404, "Stanza non trovata o scaduta.");
  findPlayerSoft(room, playerId, token);
  if (since && Number(since) === room.v) return { unchanged: true, v: room.v, serverNow: Date.now() };
  return view(room, playerId);
}

function findPlayerSoft(room, playerId, token) {
  const p = room.players.find((x) => x.id === playerId);
  if (!p) throw new HttpError(410, "Sei stato rimosso dalla stanza.");
  if (p.token !== token) throw new HttpError(403, "Non fai parte di questa stanza.");
}

// ---------- Vista per un singolo giocatore (non svela i ruoli altrui) ----------

function view(room, playerId) {
  const g = room.game;
  const v = {
    v: room.v,
    serverNow: Date.now(),
    code: room.code,
    phase: room.phase,
    round: room.round,
    hostId: room.hostId,
    me: playerId,
    players: room.players.map((p) => ({ id: p.id, name: p.name, score: p.score })),
    settings: room.settings,
    allCategories: Object.keys(CATEGORIE),
    game: null,
  };
  if (!g) return v;

  const inGame = g.participants.includes(playerId);
  const isImp = g.impostors.includes(playerId);
  const over = room.phase === "result";
  v.game = {
    inGame,
    role: inGame ? (isImp ? "impostore" : "civile") : null,
    word: over || (inGame && !isImp) ? g.word : null,
    category: over || (inGame && (!isImp || room.settings.hintCategory)) ? g.category : null,
    impostorCount: g.impostors.length,
    participants: g.participants,
    order: g.order,
    turn: g.turn,
    timerEnd: g.timerEnd,
    voted: Object.keys(g.votes),
    myVote: g.votes[playerId] || null,
    eliminatedId: g.eliminatedId,
  };
  if (over) {
    Object.assign(v.game, {
      impostors: g.impostors,
      votes: g.votes,
      tie: g.tie,
      guess: g.guess,
      winner: g.winner,
      reason: g.reason,
    });
  } else if (room.phase === "guessing") {
    v.game.impostors = [g.eliminatedId];
  }
  return v;
}
