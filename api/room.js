// Funzione serverless Vercel: /api/room
//   GET  /api/room?code=ABCD&playerId=..&token=..&since=<versione>  → stato della stanza
//   POST /api/room  { action: "create" | "join" | <azione>, ... }   → crea/entra/agisce
import { create, join, act, getState } from "../lib/game.js";
import { usingRedis, redisEnvNames } from "../lib/store.js";

async function readBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  let raw = "";
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : {};
}

// Identifica il deploy: se cambia, i client ricaricano la pagina per avere il codice nuovo.
const BUILD = process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || String(Date.now());

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader("X-Build", BUILD);
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}

export default async function handler(req, res) {
  try {
    if (process.env.VERCEL && !usingRedis) {
      const seen = redisEnvNames.length ? ` Variabili trovate: ${redisEnvNames.join(", ")}.` : " Nessuna variabile Redis trovata.";
      return send(res, 503, {
        error: "Database non configurato: collega Upstash Redis al progetto Vercel e rifai il deploy (vedi README)." + seen,
      });
    }
    if (req.method === "GET") {
      const q = req.query || Object.fromEntries(new URL(req.url, "http://x").searchParams);
      return send(res, 200, await getState(q));
    }
    if (req.method === "POST") {
      const body = await readBody(req);
      if (body.action === "create") return send(res, 200, await create(body));
      if (body.action === "join") return send(res, 200, await join(body));
      return send(res, 200, await act(body));
    }
    res.setHeader("Allow", "GET, POST");
    return send(res, 405, { error: "Metodo non consentito." });
  } catch (err) {
    const status = err.status || 500;
    if (status === 500) console.error(err);
    return send(res, status, { error: status === 500 ? "Errore del server, riprova." : err.message });
  }
}
