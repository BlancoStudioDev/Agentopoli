#!/usr/bin/env bash
# Installa gli agenti specializzati di Agentopoli e la skill del Consiglio
# per Claude Code (~/.claude) e OpenCode (~/.config/opencode). Idempotente.
#   bash deploy/install-agents.sh            installa / aggiorna
#   bash deploy/install-agents.sh --prova    mostra cosa farebbe
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROVA=0; [ "${1:-}" = "--prova" ] && PROVA=1
CLAUDE_AGENTS="$HOME/.claude/agents"
CLAUDE_SKILLS="$HOME/.claude/skills"
OC_AGENTS="$HOME/.config/opencode/agent"
OC_MODEL="opencode/deepseek-v4.1-flash-free"   # su OpenCode solo questo modello (scelta di Tommaso)

run() { if [ "$PROVA" = 1 ]; then echo "[prova] $*"; else "$@"; fi; }
run mkdir -p "$CLAUDE_AGENTS" "$CLAUDE_SKILLS/consiglio"
[ -d "$HOME/.config/opencode" ] && run mkdir -p "$OC_AGENTS"

for f in "$ROOT"/agents/prompts/*.md; do
  id="$(basename "$f" .md)"
  desc="$(sed -n 's/^description: //p' "$f" | head -1)"
  body="$(awk 'BEGIN{n=0} /^---$/{n++; next} n>=2{print}' "$f")"
  # Claude Code: subagente utente (stesso modello del thread che lo chiama)
  if [ "$PROVA" = 1 ]; then echo "[prova] scriverei $CLAUDE_AGENTS/$id.md"; else
    { printf -- '---\nname: %s\ndescription: %s\nmodel: inherit\n---\n' "$id" "$desc"; printf '%s\n' "$body"; } > "$CLAUDE_AGENTS/$id.md"
  fi
  # OpenCode: subagente con DeepSeek V4.1 Flash gratuito
  if [ -d "$HOME/.config/opencode" ]; then
    if [ "$PROVA" = 1 ]; then echo "[prova] scriverei $OC_AGENTS/$id.md"; else
      { printf -- '---\ndescription: %s\nmode: subagent\nmodel: %s\n---\n' "$desc" "$OC_MODEL"; printf '%s\n' "$body"; } > "$OC_AGENTS/$id.md"
    fi
  fi
done

run cp "$ROOT/skills/consiglio/SKILL.md" "$CLAUDE_SKILLS/consiglio/SKILL.md"
echo "Agenti installati: $(ls "$ROOT"/agents/prompts/*.md | xargs -n1 basename | sed 's/\.md$//' | tr '\n' ' ')"
echo "Skill: consiglio"
