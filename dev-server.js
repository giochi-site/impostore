// Server di sviluppo locale: serve /public e la funzione /api/room come farebbe Vercel.
// Uso: npm run dev  →  http://localhost:3000
// Senza variabili Upstash le stanze restano in memoria (si perdono al riavvio).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import handler from "./api/room.js";
import { usingRedis } from "./lib/store.js";

const PORT = Number(process.env.PORT) || 3000;
const ROOT = join(import.meta.dirname, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/api/room") return handler(req, res);
  const path = normalize(join(ROOT, url.pathname === "/" ? "index.html" : url.pathname));
  if (!path.startsWith(ROOT)) { res.statusCode = 403; return res.end(); }
  try {
    const data = await readFile(path);
    res.setHeader("Content-Type", TYPES[extname(path)] || "application/octet-stream");
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end("Not found");
  }
}).listen(PORT, () => {
  console.log(`Impostore su http://localhost:${PORT} (archivio: ${usingRedis ? "Upstash Redis" : "memoria"})`);
});
