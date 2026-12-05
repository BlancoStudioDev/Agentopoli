# Agentopoli

Il villaggio 3D degli agenti di Tommaso: **https://agenti.blancostudio.dev**

Ogni thread di T3 Code (blancoserver, cellulare, Mac) diventa un omino che va nel suo ufficio e lavora
alla scrivania; quando il thread finisce festeggia e torna in piazza. Senza login si vede tutto ma i
titoli dei compiti sono nascosti. `?demo` mostra una simulazione con dati inventati.

## Il mondo

- **Isola Claude** (centro): uffici specializzati, ognuno con il suo agente residente
  - ⚖️ Studio Legale · Avv. Lea · `legale`
  - 🔎 Agenzia SEO & Web · Sergio SEO · `seo`
  - ⚙️ Ingegneria Software · Ing. Bruno · `ingegneria`
  - 🖥️ Ufficio Informatico · Nico · `informatica`
  - 📚 Biblioteca & Ricerca · Dott.ssa Rita · `ricerca`
  - 🎨 Atelier Design · Greta · `design`
  - 💶 Fisco & Finanza · Rag. Franco · `finanza`
  - 🚴 Palestra Salute · Coach Paola · `salute`
  - ☕ Coworking in piazza · Claudio, per i compiti generici
- 🏛️ **Palazzo del Consiglio**: Claude Opus 5.5 (presidente), Gemini 4 Hydrogen e DeepSeek V4.1 Flash.
- 🐋 **Palazzo OpenCode** e ✨ **Torre Antigravity**, su isole collegate da ponti: laboratori dove
  lavorano i compiti delegati a DeepSeek e a Gemini; il cappello di ogni ricercatore dice il mestiere.

Uffici, colori, parole chiave, membri del consiglio e mappatura progetto → ufficio stanno in
`config/world.json` (il server la rilegge da solo quando cambia).

### Come un thread finisce in un ufficio

1. titolo che inizia con `Consiglio` → Palazzo del Consiglio (seggio in base al provider);
2. `@legale`, `[seo]`… nel titolo o all'inizio del primo messaggio → quell'ufficio;
3. provider OpenCode / Antigravity → il loro laboratorio;
4. altrimenti punteggio delle parole chiave (titolo ×3, primo messaggio ×1) + progetto (`projects`, +2);
5. nessun ufficio chiaro → Coworking.

## Agenti specializzati

Sorgente unica in `agents/prompts/*.md`. `bash deploy/install-agents.sh` li installa come
subagenti di Claude Code (`~/.claude/agents/`, modello del thread) e di OpenCode
(`~/.config/opencode/agent/`, solo `opencode/deepseek-v4.1-flash-free`) e copia la skill
`skills/consiglio` in `~/.claude/skills/`. Da un thread: «chiedi all'agente legale…» oppure `@seo …`.

## Il Consiglio

Skill `consiglio` (`skills/consiglio/SKILL.md`). Si attiva dicendo **«usa il consiglio»**: il
thread corrente fa da presidente, delega la stessa revisione a Gemini 4 Hydrogen (Antigravity) e a
DeepSeek (OpenCode) con titolo `Consiglio · <membro> · <tema>`, fa la sua revisione, verifica i
rilievi e scrive il verdetto. Nel mondo i membri si siedono alla tavola rotonda e il cristallo si
accende. `council.active` in `world.json` diventa `true` al primo uso vero.

## Server

`server/agentopoli.py` (solo libreria standard Python) su 127.0.0.1:8150, servizio utente
`agentopoli` (`systemctl --user status|restart agentopoli`, log `journalctl --user -u agentopoli`).
Pubblicato con `sudo subdominio crea agenti --porta 8150`.

- Legge `~/.t3/userdata/statev2.sqlite` di T3 Code **in sola lettura** ogni 2 s (`server/collector.py`).
- `GET /api/state`, `GET /api/stream` (Server-Sent Events), `GET /api/config`.
- Login: `python3 server/agentopoli.py password` (hash scrypt in `data/auth.json`, chiude le sessioni).
  Cookie HttpOnly, Secure, SameSite=Strict, 30 giorni; 5 tentativi ogni 10 minuti per IP.
- Reporter remoti: `python3 server/agentopoli.py token NOME` → `POST /api/ingest` con Bearer.
- `data/` (700) contiene hash della password, sessioni e token: non va mai committata.

## Mac

Sul Mac, una volta sola:

    ssh blancostudio 'cat ~/code/agentopoli/deploy/mac/install-mac.sh' | bash

Installa in `~/.agentopoli` il reporter (launchd `dev.blancostudio.agentopoli`, log in
`~/.agentopoli/reporter.log`) che manda lo stato dei thread T3 Code del Mac ogni 3 s, e installa
agenti e skill anche per Claude Code e OpenCode del Mac. Per toglierlo:
`launchctl bootout gui/$(id -u)/dev.blancostudio.agentopoli`.

## Frontend

`web/` statico, three.js 0.170 in `web/vendor` (niente CDN, CSP `script-src 'self'`).
`js/world.js` isole ed edifici, `js/people.js` omini e pose, `js/main.js` regia, percorsi, interfaccia.
Link diretti agli edifici: `#legale`, `#consiglio`, `#opencode`… Tasti: H vista, N giorno/notte,
G giro automatico, Esc chiudi. Il cielo segue l'ora di Milano.
