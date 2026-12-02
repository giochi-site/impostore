// Archivio delle stanze.
// - In produzione (Vercel) usa Upstash Redis tramite REST.
// - In locale, se mancano le variabili d'ambiente, usa la memoria del processo.

const TTL_SECONDS = 60 * 60 * 6; // le stanze scadono dopo 6 ore di inattività

// Vercel può aggiungere un prefisso personalizzato alle variabili (es. STORAGE_KV_REST_API_URL),
// quindi cerchiamo qualsiasi variabile che finisca con il nome atteso.
function findRestCredentials(env) {
  const pairs = [
    ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"],
    ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  ];
  for (const [urlName, tokenName] of pairs) {
    for (const name of Object.keys(env)) {
      if (!name.endsWith(urlName) || !env[name]) continue;
      const prefix = name.slice(0, -urlName.length);
      const tok = env[prefix + tokenName];
      if (tok) return { url: env[name], token: tok };
    }
  }
  return {};
}

const { url, token } = findRestCredentials(process.env);

/** Nomi (mai i valori) delle variabili che sembrano legate a Redis: utili per capire cosa manca. */
export const redisEnvNames = Object.keys(process.env).filter((n) => /REDIS|KV_/.test(n)).sort();

const key = (code) => `impostore:room:${code}`;

// Scrive il nuovo valore solo se la versione salvata è ancora quella letta (compare-and-set),
// così due richieste contemporanee (es. due voti) non si sovrascrivono a vicenda.
const CAS_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
local expected = tonumber(ARGV[2])
if expected == 0 then
  if cur then return 0 end
else
  if not cur then return 0 end
  if cjson.decode(cur).v ~= expected then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
return 1
`;

async function redis(command) {
  const r = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await r.json();
  if (data.error) throw new Error("Redis: " + data.error);
  return data.result;
}

const memory = globalThis.__impostoreMemory || (globalThis.__impostoreMemory = new Map());

const redisStore = {
  async get(code) {
    const raw = await redis(["GET", key(code)]);
    return raw ? JSON.parse(raw) : null;
  },
  async cas(code, room, expectedVersion) {
    const ok = await redis(["EVAL", CAS_SCRIPT, "1", key(code), JSON.stringify(room), String(expectedVersion), String(TTL_SECONDS)]);
    return ok === 1;
  },
};

const memoryStore = {
  async get(code) {
    const entry = memory.get(code);
    if (!entry || entry.expires < Date.now()) return null;
    return structuredClone(entry.room);
  },
  async cas(code, room, expectedVersion) {
    // Controllo e scrittura senza await in mezzo: atomici rispetto alle altre richieste.
    const entry = memory.get(code);
    const curV = entry && entry.expires >= Date.now() ? entry.room.v : 0;
    if (curV !== expectedVersion) return false;
    memory.set(code, { room: structuredClone(room), expires: Date.now() + TTL_SECONDS * 1000 });
    return true;
  },
};

export const store = url && token ? redisStore : memoryStore;
export const usingRedis = Boolean(url && token);

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Legge la stanza, applica `mutate` e salva, ritentando in caso di scritture concorrenti. */
export async function updateRoom(code, mutate) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const room = await store.get(code);
    if (!room) throw new HttpError(404, "Stanza non trovata. Controlla il codice.");
    if (room.closed) throw new HttpError(410, "La stanza è stata chiusa: l'host è uscito.");
    const before = room.v;
    const result = mutate(room);
    room.v = before + 1;
    room.updatedAt = Date.now();
    if (await store.cas(code, room, before)) return { room, result };
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
  }
  throw new HttpError(409, "Troppe richieste contemporanee, riprova.");
}

export async function createRoom(code, room) {
  room.v = 1;
  room.updatedAt = Date.now();
  return store.cas(code, room, 0);
}
