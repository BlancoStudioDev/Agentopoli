#!/usr/bin/env bash
# Installa gli agenti specializzati di Agentopoli e le skill (consiglio, equipaggio)
# per Claude Code (~/.claude) e OpenCode (~/.config/opencode). Idempotente.
#   bash deploy/install-agents.sh            installa / aggiorna
#   bash deploy/install-agents.sh --prova    mostra cosa farebbe
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROVA=0; [ "${1:-}" = "--prova" ] && PROVA=1
CLAUDE_AGENTS="$HOME/.claude/agents"
CLAUDE_SKILLS="$HOME/.claude/skills"
OC_AGENTS="$HOME/.config/opencode/agent"
OC_MODEL="opencode/deepseek-v4.1-flash-free"   # gli agenti degli uffici su OpenCode usano solo questo modello (scelta di Tommaso)

run() { if [ "$PROVA" = 1 ]; then echo "[prova] $*"; else "$@"; fi; }
run mkdir -p "$CLAUDE_AGENTS" "$CLAUDE_SKILLS"
[ -d "$HOME/.config/opencode" ] && run mkdir -p "$OC_AGENTS"

for f in "$ROOT"/agents/prompts/*.md; do
  id="$(basename "$f" .md)"
  desc="$(sed -n 's/^description: //p' "$f" | head -1)"
  # facoltativi nel frontmatter del prompt: model (opus, sonnet, haiku o id completo) ed effort (low, medium, high, xhigh, max)
  model="$(awk 'BEGIN{n=0} /^---$/{n++; next} n==1 && /^model: /{sub(/^model: /,""); print; exit}' "$f")"
  effort="$(awk 'BEGIN{n=0} /^---$/{n++; next} n==1 && /^effort: /{sub(/^effort: /,""); print; exit}' "$f")"
  extra="model: ${model:-inherit}"
  [ -n "$effort" ] && extra="$extra
effort: $effort"
  body="$(awk 'BEGIN{n=0} /^---$/{n++; next} n>=2{print}' "$f")"
  # Claude Code: subagente utente (modello del thread che lo chiama, salvo model/effort nel prompt)
  if [ "$PROVA" = 1 ]; then echo "[prova] scriverei $CLAUDE_AGENTS/$id.md"; else
    { printf -- '---\nname: %s\ndescription: %s\n%s\n---\n' "$id" "$desc" "$extra"; printf '%s\n' "$body"; } > "$CLAUDE_AGENTS/$id.md"
  fi
  # OpenCode: subagente con DeepSeek V4.1 Flash gratuito
  if [ -d "$HOME/.config/opencode" ]; then
    if [ "$PROVA" = 1 ]; then echo "[prova] scriverei $OC_AGENTS/$id.md"; else
      { printf -- '---\ndescription: %s\nmode: subagent\nmodel: %s\n---\n' "$desc" "$OC_MODEL"; printf '%s\n' "$body"; } > "$OC_AGENTS/$id.md"
    fi
  fi
done

SKILLS=""
for d in "$ROOT"/skills/*/; do
  name="$(basename "$d")"
  [ -f "$d/SKILL.md" ] || continue
  run mkdir -p "$CLAUDE_SKILLS/$name"
  run cp "$d/SKILL.md" "$CLAUDE_SKILLS/$name/SKILL.md"
  SKILLS="$SKILLS $name"
done
echo "Agenti installati: $(ls "$ROOT"/agents/prompts/*.md | xargs -n1 basename | sed 's/\.md$//' | tr '\n' ' ')"
echo "Skill:$SKILLS"
