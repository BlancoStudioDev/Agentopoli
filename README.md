# Agentopoli

La base su Marte degli agenti di Tommaso: **https://agenti.blancostudio.dev**

Un mondo marziano completo in three.js (terreno continuo con dune, crateri, un canyon, montagne e
Olympus Mons all'orizzonte, rover, razzo, serre, lune), stile giocoso low-poly. Ogni thread di T3 Code
(blancoserver, cellulare, Mac) diventa un **astronauta** che entra nella cupola del suo reparto e lavora
alla scrivania; quando il thread finisce festeggia e torna sulla piazzola. Le cupole si aprono a spicchi
verso la camera (del tutto da vicino o dall'alto) per mostrare chi lavora. Senza login si vede tutto ma
i titoli dei compiti sono nascosti. `?demo` mostra una simulazione con dati inventati.

## Il mondo

- **Base Claude** (centro): una cupola per reparto, ognuna con il suo astronauta residente
  - ⚖️ Modulo Legale & Trattati · Avv. Lea · `legale`
  - 📡 Torre Radio SEO · Sergio SEO · `seo`
  - 🛠️ Officina Rover · Ing. Bruno · `ingegneria`
  - 🛰️ Centro Comunicazioni · Nico · `informatica`
  - 🔬 Laboratorio Geologico · Dott.ssa Rita · `ricerca`
  - 🎨 Atelier Habitat · Greta · `design`
  - 💶 Magazzino Risorse · Rag. Franco · `finanza`
  - 🩺 Infermeria & Palestra · Coach Paola · `salute`
  - ☕ Mensa della base · Claudio, per i compiti generici
- 🏛️ **Cupola del Consiglio** (vetro geodetico): alla tavola rotonda il Gran Consiglio (Claude Opus 5.5
  presidente, GPT-6.2 Sol vicepresidente, Gemini 4 Hydrogen, DeepSeek V4.1 Flash, GLM 5.3); sui banchi dell'emiciclo i consigli minori.
- 🐋 **Stazione OpenCode** (con il dirigibile‑balena) e ✨ **Stazione Antigravity** (cupola sospesa),
  lungo le strade est e ovest: lì lavorano i compiti delegati a DeepSeek, ai modelli di OmniRoute e a Gemini.
- `>_` **Stazione OpenAI**, dietro gli Alloggi (ci si arriva dalla loro strada): lavorano gli astronauti GPT
  di Codex, che gira sul Mac, e ci abita GPT-6.2 Sol, il vicepresidente del Consiglio. Sopra la cupola e sopra
  la testa degli agenti OpenAI c'è il nodo di ChatGPT (`openaiMark` in `kit.js`, dal logo SVG).
- 📟 **Equipaggio su chiamata**: sulle panchine davanti alla Stazione OpenCode aspettano i modelli gratuiti
  di OmniRoute (Qwen, SenseNova, DeepSeek di Token Harbor, Groq). Si alzano solo quando qualcuno li chiama
  per nome o quando si riunisce il Consiglio. Qwen 3.8 Max fa eccezione e gira libero per la stazione.

Uffici, colori, parole chiave, membri del consiglio e mappatura progetto → ufficio stanno in
`config/world.json` (il server la rilegge da solo quando cambia).

### Come un thread finisce in un ufficio

1. titolo che inizia con `Consiglio` → Palazzo del Consiglio (seggio in base al provider);
2. `@legale`, `[seo]`… nel titolo o all'inizio del primo messaggio → quell'ufficio;
3. provider OpenCode / Antigravity → il loro laboratorio;
4. altrimenti punteggio delle parole chiave (titolo ×3, primo messaggio ×1) + progetto (`projects`, +2);
5. nessun ufficio chiaro → Coworking.

## Giorno, notte e Alloggi

Il cielo segue il sole vero di Milano (`web/js/clock.js`): alba, tramonto e crepuscolo arrivano alle ore giuste in ogni stagione.
Ogni astronauta (residenti degli uffici, Claudio, Gran Consiglio, equipaggio) ha il suo letto negli **Alloggi**, la cupola dietro al Consiglio.
Vanno a dormire verso le 22:30 e si alzano all'alba (non prima delle 6:30), ognuno sfalsato fino a 45 minuti.
Se arriva un compito chi dorme si sveglia e va a lavorare; finito, se è ancora notte, torna a letto.
Per provare un'altra ora: `?ora=23:30` nell'indirizzo (anche con `?demo`).

## Rampa delle consegne

Il razzo a sud della base parte a ogni consegna: quando un progetto in `~/code` o `~/services` viene caricato su GitHub
(o su un altro remoto) da questo server. Il server legge il reflog dei rami remoti e conta solo i push («update by push»),
non i pull. Toccando il razzo si vedono le ultime consegne dei 7 giorni (i nomi dei progetti solo dopo l'accesso).

## Quartiere dei progetti

Ogni progetto di T3 Code ha la sua **bolla**, costruita (con il cantiere) la prima volta che qualcuno ci
lavora e poi mai demolita: le bolle stanno in `data/city.json`, ognuna con il suo lotto lungo uno dei sei
viali che partono dalla piazza. Quando due o più agenti lavorano nello stesso momento sullo stesso progetto
si trasferiscono tutti nella sua bolla (coworking del progetto) e ci restano finché il loro thread non finisce;
da soli restano nel loro modulo. Restano fuori i thread senza progetto («No project») e il Consiglio.
Senza login i nomi dei progetti sono nascosti («Progetto 3»). Regole in `city` di `world.json`
(`exclude`, `teamMin`).

## Agenti specializzati

Sorgente unica in `agents/prompts/*.md`. `bash deploy/install-agents.sh` li installa come
subagenti di Claude Code (`~/.claude/agents/`, modello del thread) e di OpenCode
(`~/.config/opencode/agent/`, solo `opencode/deepseek-v4.1-flash-free`) e copia la skill
`skills/consiglio` in `~/.claude/skills/`. Da un thread: «chiedi all'agente legale…» oppure `@seo …`.

### Aggiungere un agente

1. `agents/prompts/<id>.md` (id minuscolo, solo lettere): frontmatter con `name: <id>`, `description:`
   (una riga: chi è e quando usarlo) e, se serve, `model:` (`opus`, `sonnet`, `haiku`) ed `effort:`
   (`low`, `medium`, `high`); poi il prompt. Senza `model:` usa il modello del thread.
2. `bash deploy/install-agents.sh` lo installa in `~/.claude/agents/` e `~/.config/opencode/agent/`.
3. Nel mondo: un nuovo elemento in `offices` di `config/world.json` con `id` uguale al file, `name`,
   `icon`, `color`, `roof`, `angle` libero (oggi occupati 0, 45, 75, 110, 145, 180, 215, 250, 285, 315;
   libero per esempio 345), `radius` 31, `agent` (`name`, `role`, `accessory`, `skin`, `hair`),
   `description` e `keywords`. Controlla il JSON (`python3 -m json.tool config/world.json`) e
   riavvia: `systemctl --user restart agentopoli`. Verifica con
   `curl -s 127.0.0.1:8150/api/config | grep <id>`.
4. Per interrogarlo fuori da un thread: `claude -p --agent <id> "domanda"` (usa model ed effort del
   prompt; da Paloma con `timeout 300`), oppure su OpenCode gratis:
   `opencode run --agent <id> -m opencode/deepseek-v4.1-flash-free "domanda"`.

## Il Consiglio

Skill `consiglio` (`skills/consiglio/SKILL.md`). Si attiva dicendo **«usa il consiglio»**: il
thread corrente fa da presidente e convoca tutti con titolo `Consiglio · <membro> · <tema>`.
C'è una gerarchia:

| livello | membri | come lavora | voto |
|---|---|---|---|
| 👑 Gran Consiglio | Opus (presidente), GPT-6.2 Sol (vicepresidente, ragionamento alto, Codex sul Mac), Gemini 4 Hydrogen, DeepSeek V4.1 Flash (riserva: Token Harbor), GLM 5.3 | `delegate_task`, con strumenti | sì |
| 🧪 Commissione Qwen | Qwen 3.8 Max, Qwen 3.7 Max, Qwen3 Coder Plus, Qwen 3.5 397B | `delegate_task` su OpenCode (xKiro) | no |
| 🎓 Commissione Cadetti | Qwen 3.7 Plus, Qwen 3.7 Flash, Qwen 3.6 27B, Qwen3 VL Plus, SenseNova 6.8, Nemotron 3 Ultra, Nemotron 3.5 Super VL | consulto sul solo fascicolo (≤ ~60k token) | no |
| ⚡ Commissione Lampo | Qwen 3.8 27B, GPT-OSS 120B, GPT-OSS 20B | consulto Groq sul solo fascicolo (≤ ~5k token) | no |

GPT-6.2 Sol decide con il presidente: oltre al voto scrive una decisione motivata, che nel verdetto pesa
più degli altri pareri. Gira solo sul Mac: il reporter del Mac manda al server anche stato e quote di
Codex (`providerCaches` nell'ingest, salvati in `data/remote_providers.json`), così `strumenti.py` sa se
GPT c'è; se il Mac tace da più di 10 minuti il verdetto è «no».

**Limite OpenAI di Tommaso.** Il reporter del Mac (`collector.py --limite-openai 30`, messo da `install-mac.sh`)
spegne il Codex di T3 Code (`providerInstances.codex.enabled` in `settings.json`, T3 lo applica subito) quando la
finestra di 5 ore di OpenAI scende al 30% rimasto o meno, e lo riaccende quando la finestra si azzera; se lo si
riaccende a mano prima, lo rispegne. Il Consiglio usa un'altra istanza, `codex_consiglio` («OpenAI · Consiglio»,
stesso account), creata dal reporter e sempre accesa. Stato in `~/.agentopoli/openai-guard.json` sul Mac.

I consigli minori fanno solo segnalazioni: il presidente le verifica e, se serve, le rinvia al Gran
Consiglio. Si può chiedere solo «il gran consiglio» o solo una commissione. Nel mondo il Gran Consiglio
siede alla tavola rotonda, le commissioni ai banchi con i leggii e il cristallo si accende.
`council.active` in `world.json` diventa `true` al primo uso vero.

## Equipaggio su chiamata

`crew` in `world.json`, skill `equipaggio`. Regola: questi modelli non si usano mai di propria
iniziativa, solo quando Tommaso li nomina («usa un subagente di Qwen 3.7 Max per…»), e fanno il ruolo
che dice lui. Eccezione: Qwen 3.8 Max (`autonomous: true`) gli agenti possono usarlo da soli per
programmare, come DeepSeek V4.1 Flash; nel mondo non sta in panchina ma gira per la stazione.

🔧 **Bottega degli apprendisti** (lato sud della Stazione OpenCode): Nemotron 3 Ultra 550B e Nemotron 3.5
Super VL, gratis su OpenRouter, deboli nei test indipendenti ma velocissimi. Gli agenti possono dargli da
soli compiti minori (bozze di codice, test, conversioni, riassunti, screenshot) con un consulto, e la bozza la
rivede sempre un modello più forte prima dell'uso:

    python3 server/consulto.py --chi nemotron-ultra --revisore qwen-max --titolo "Nemotron 3 Ultra 550B · tema" --file compito.md Quelli con `via: opencode` lavorano come subagenti OpenCode (`omniroute/...` in
`~/.config/opencode/opencode.jsonc`). Quelli Groq (`via: consulto`) non reggono il prompt di OpenCode
(limite di ~8000 token al minuto) e si usano con un consulto senza strumenti:

    python3 server/consulto.py --chi qwen-27b --titolo "Qwen 3.8 27B · tema" --file testo.md
    python3 server/consulto.py --elenco

Il consulto scrive un file in `data/consulti/`: il server lo legge e l'astronauta lavora nel mondo
mentre il modello risponde. La chiave di OmniRoute viene letta da `~/.config/omniroute/opencode-key`.

## Limiti, velocità e verdetti dei modelli

La scheda «Limiti e modelli» (tasto in alto, solo con l'accesso) e il comando `python3 server/strumenti.py` dicono, per ogni modello del Consiglio e dell'equipaggio, se adesso conviene usarlo:

- **usa** · **cautela** (quota quasi finita, lento, a volte non risponde) · **riserva** (solo se non c'è altro) · **no** (quota finita, ritirato o giù, con il momento del ritorno quando si sa);
- **velocità vera**: la sonda (`server/sonda.py`, dentro il server) manda a ogni modello la stessa domanda breve ogni 3 ore (6 per Runcrate e AI Studio, 12 per Cohere; dopo un errore riprova entro 45 minuti, e mai prima del ritorno dichiarato). Misura prima risposta, tempo totale e token al secondo; i risultati stanno in `data/sonde.json`;
- **lavori veri**: quante chiamate sono riuscite negli ultimi 7 giorni in OmniRoute e quanto ci mettono di solito;
- **contesto**: finestra del modello, quanto testo gli diamo nei consulti e, per Groq, il tetto per richiesta;
- **regole dei provider** (`config/provider_facts.json`): quote dichiarate e quando si azzerano (mezzanotte UTC, ora del Pacifico, lunedì, inizio mese).

`consulto.py` rifiuta da solo un modello col verdetto «no» (codice 5, `--forza` per chiamarlo lo stesso). Le skill `consiglio` ed `equipaggio` chiedono al presidente di guardare `strumenti.py` prima di convocare.

## Server

`server/agentopoli.py` (solo libreria standard Python) su 127.0.0.1:8150, servizio utente
`agentopoli` (`systemctl --user status|restart agentopoli`, log `journalctl --user -u agentopoli`).
Pubblicato con `sudo subdominio crea agenti --porta 8150`.

- Legge `~/.t3/userdata/statev2.sqlite` di T3 Code **in sola lettura** ogni 2 s (`server/collector.py`).
- `GET /api/state`, `GET /api/stream` (Server-Sent Events), `GET /api/config`.
- `GET /api/limits` (solo con login): quote e stato di provider e modelli, con il consiglio «usa / evita».
  Nasce da `server/limits.py`, che legge in sola lettura le cache di T3 Code (`~/.t3/caches`), il database
  di OmniRoute (`~/.omniroute/storage.sqlite`) e `config/world.json`; la risposta resta in memoria per un
  minuto. Nel mondo si apre dal pulsante col tachimetro in alto (tasto `L`) e si filtra tra «Da usare»,
  «Da evitare» e «Tutti».
- Login: `python3 server/agentopoli.py password` (hash scrypt in `data/auth.json`, chiude le sessioni).
  Cookie HttpOnly, Secure, SameSite=Strict, 30 giorni; 5 tentativi ogni 10 minuti per IP.
- Reporter remoti: `python3 server/agentopoli.py token NOME` → `POST /api/ingest` con Bearer.
- `data/` (700) contiene hash della password, sessioni e token: non va mai committata.

## Mac

Sul Mac, una volta sola:

    ssh blancostudio 'cat ~/code/agentopoli/deploy/mac/install-mac.sh' > /tmp/agentopoli-install.sh && bash /tmp/agentopoli-install.sh

Installa in `~/.agentopoli` il reporter (launchd `dev.blancostudio.agentopoli`, log in
`~/.agentopoli/reporter.log`) che manda lo stato dei thread T3 Code del Mac ogni 3 s, e installa
agenti e skill anche per Claude Code e OpenCode del Mac. Per toglierlo:
`launchctl bootout gui/$(id -u)/dev.blancostudio.agentopoli`.

## Frontend

`web/` statico, three.js 0.170 in `web/vendor` (niente CDN, CSP `script-src 'self'`).
`js/world.js` terreno, cupole e paesaggio, `js/people.js` astronauti e pose, `js/main.js` regia, percorsi, interfaccia.
Link diretti agli edifici: `#legale`, `#consiglio`, `#opencode`… Tasti: H vista, N giorno/notte,
G giro automatico, Esc chiudi. Il cielo segue l'ora di Milano.
