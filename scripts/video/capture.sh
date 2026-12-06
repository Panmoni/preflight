#!/usr/bin/env bash
# Records the demo video's six silent scenes from the live site and explorers, then writes a
# silent preview at the script's own pace. usage: scripts/video/capture.sh [scene numbers, default 1-6]
# Output: ~/Videos/preflight/s<N>/capture.mp4 and ~/Videos/preflight/preview.mp4. Scene 2 runs one
# real Standard check ($0.02 from the demo buyer's daily budget).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${PREFLIGHT_VIDEO_OUT:-$HOME/Videos/preflight}
export EXPLAINER_TOOLS=${EXPLAINER_TOOLS:-$HOME/.${CLAUDE_DIR_NAME:-claude}/skills/explainer/tools}
cap=$here/capture-hd.mjs
export CAPTURE_SCALE=${CAPTURE_SCALE:-1.5}
export PREFLIGHT_VIDEO_PAGES=$out/pages
scenes=("$@"); [ ${#scenes[@]} -gt 0 ] || scenes=(1 2 3 4 5 6)
for n in "${scenes[@]}"; do
  [ "$n" -lt 3 ] || python3 "$here/pages.py" "$out/pages"   # after scene 2, so the ledger shows its check
  node "$cap" "$here/s$n.mjs" --out "$out/s$n" --size 1920x1080 --fps 30
done
list=$(mktemp); for n in 1 2 3 4 5 6; do [ -f "$out/s$n/capture.mp4" ] && echo "file '$out/s$n/capture.mp4'" >>"$list"; done
ffmpeg -loglevel error -y -f concat -safe 0 -i "$list" -c copy "$out/preview.mp4"; rm -f "$list"
for n in 1 2 3 4 5 6; do [ -f "$out/s$n/capture.mp4" ] && printf 's%s %6.1fs\n' "$n" "$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$out/s$n/capture.mp4")"; done
echo "preview: $out/preview.mp4"
