#!/usr/bin/env bash
# Collega il Mac ad Agentopoli. Da lanciare SUL MAC (usa l'accesso SSH "blancostudio" che c'è già):
#   ssh blancostudio 'cat ~/code/agentopoli/deploy/mac/install-mac.sh' > /tmp/agentopoli-install.sh && bash /tmp/agentopoli-install.sh
# (gli ssh interni usano -n: con «| bash» si mangiavano il resto dello script dallo standard input)
# Fa tre cose: installa il reporter (launchd) che manda lo stato dei thread T3 Code del Mac e applica il limite
# OpenAI (il Codex di T3 si spegne al 30% rimasto delle 5 ore; AGENTOPOLI_LIMITE_OPENAI per cambiarlo),
# installa gli agenti specializzati e la skill del Consiglio per Claude Code e OpenCode del Mac.
set -euo pipefail
HOST="${AGENTOPOLI_SSH:-blancostudio}"
REMOTE="code/agentopoli"
DIR="$HOME/.agentopoli"
LABEL="dev.blancostudio.agentopoli"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

mkdir -p "$DIR" "$HOME/Library/LaunchAgents"
echo "→ copio reporter, agenti e skill da $HOST"
ssh -n -o BatchMode=yes "$HOST" "tar -C ~/$REMOTE -cf - server/collector.py agents/prompts skills deploy/install-agents.sh config/world.json" | tar -C "$DIR" -xf -
ssh -n -o BatchMode=yes "$HOST" "cat ~/$REMOTE/data/.token-mac" > "$HOME/.agentopoli-token"
chmod 600 "$HOME/.agentopoli-token"

PY="$(command -v python3)"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$PY</string><string>$DIR/server/collector.py</string>
    <string>--push</string><string>https://agenti.blancostudio.dev</string>
    <string>--env</string><string>mac</string>
    <string>--limite-openai</string><string>${AGENTOPOLI_LIMITE_OPENAI:-30}</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardErrorPath</key><string>$DIR/reporter.log</string>
  <key>StandardOutPath</key><string>$DIR/reporter.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST"
echo "→ reporter avviato (log: $DIR/reporter.log)"

echo "→ installo agenti e skill"
bash "$DIR/deploy/install-agents.sh"
sleep 4
tail -3 "$DIR/reporter.log" || true
echo "Fatto. Su https://agenti.blancostudio.dev il chip 💻 MacBook diventa verde."
