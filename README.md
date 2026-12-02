https://impostore-tau.vercel.app/


# 🕵️ Impostore

Gioco di società online: tutti ricevono la stessa parola segreta, tranne l'**impostore**.
A turno ognuno dice una parola collegata, poi si vota chi è l'impostore — ognuno dal proprio telefono.

## Come funziona

- Un giocatore crea una **stanza** e condivide il codice di 4 lettere (o il link "Invita").
- L'host sceglie numero di impostori, timer, categorie e se l'impostore vede la categoria.
- Ognuno vede il proprio ruolo sul proprio telefono (tocca per mostrarlo/nasconderlo).
- Su tutti i telefoni compare lo stesso **ordine di parola** (casuale, inizia sempre un civile): niente da cliccare, si parla in quell'ordine.
- Si vota dal telefono; se l'impostore viene scoperto può tentare di indovinare la parola.
- Punti: +1 a ogni civile se vincono i civili, +2 all'impostore se vince lui.

## Struttura

```
public/        frontend statico (HTML/CSS/JS, nessuna build)
api/room.js    funzione serverless Vercel: crea/entra/azioni/stato della stanza
lib/game.js    regole del gioco (la parola e i ruoli restano sul server)
lib/store.js   archivio stanze: Upstash Redis in produzione, memoria in locale
lib/words.js   categorie e parole — aggiungine pure!
dev-server.js  server per lo sviluppo locale
```

I client fanno polling ogni ~1,5 s (le funzioni Vercel non supportano WebSocket): per un gioco a turni è più che sufficiente.
Le scritture concorrenti (es. voti simultanei) sono gestite con un compare-and-set atomico su Redis.

## Sviluppo locale

Serve Node.js 20+. Nessuna dipendenza da installare.

```bash
npm run dev
# → http://localhost:3000
```

Senza variabili d'ambiente le stanze sono tenute in memoria. Per provare con più giocatori usa più browser
o finestre in incognito (la sessione è salvata nel `localStorage`).

## Deploy su Vercel

1. Su [vercel.com](https://vercel.com) → **Add New… → Project** → importa `giochi-site/impostore`.
   Framework preset: **Other**. Non serve cambiare altro (`vercel.json` imposta già `public/` come output).
2. Nel progetto → **Storage** → **Upstash for Redis** (dal Marketplace, piano gratuito) → crea il database e collegalo al progetto.
   Vercel aggiunge da solo le variabili `KV_REST_API_URL` e `KV_REST_API_TOKEN`
   (funzionano anche `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).
   Se in fase di collegamento imposti un prefisso personalizzato (es. `STORAGE_`), va bene lo stesso.
3. **Redeploy** (Deployments → ultimo deploy → ⋯ → Redeploy): le variabili valgono solo per i deploy fatti
   *dopo* il collegamento. Ogni push su `main` verrà poi pubblicato automaticamente.

Se il sito dice "Database non configurato", il messaggio elenca i nomi delle variabili Redis che vede:
se c'è solo `REDIS_URL` hai creato un Redis non-Upstash, crea invece **Upstash for Redis**.

> Senza Redis il sito si apre ma le stanze non funzionano in modo affidabile: ogni funzione serverless ha la propria memoria.
