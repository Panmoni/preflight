#!/usr/bin/env bash
# Fits each captured scene to George's narration for that section and joins them into the demo video.
# usage: scripts/video/assemble.sh [out.mp4]   (after capture.sh)
# Narration: one clip per script row in voiceover/, named <n>.<ext>. SECTIONS maps each section to its
# clips, in order; a section with no clips yet is left out (with a warning) so a draft still builds.
# Each scene is sped up or slowed to its narration's length (0.6x–1.6x, so the on-screen beats keep
# their order and spacing), then held on its last frame or trimmed to match exactly. No music.
# Output: ~/Videos/preflight-demo.mp4, 1920x1080 H.264 + AAC.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
out=${PREFLIGHT_VIDEO_OUT:-$HOME/Videos/preflight}
final=${1:-$HOME/Videos/preflight-demo.mp4}
dur() { ffprobe -v error -show_entries format=duration -of csv=p=0 "$1"; }
SECTIONS=${SECTIONS:-"1 2|3 4 5 6 7 8|16 17 18 19 20|9 10 11 12|13 14|15"}
gap=0.35   # seconds of silence between two rows of one section
list=$out/segments.txt; : >"$list"
IFS='|' read -ra secs <<<"$SECTIONS"
for n in 1 2 3 4 5 6; do
  v=$out/s$n/capture.mp4
  [ -f "$v" ] || { echo "missing scene $v (run capture.sh)" >&2; exit 1; }
  clips=(); for k in ${secs[$((n-1))]}; do c=$(ls "$repo"/voiceover/$k.* 2>/dev/null | head -1 || true); [ -n "$c" ] && clips+=("$c"); done
  if [ ${#clips[@]} -eq 0 ]; then echo "WARNING: section $n has no narration clips (${secs[$((n-1))]}); left out" >&2; continue; fi
  a=$out/narration$n.wav; inputs=(); chain=""
  for i in "${!clips[@]}"; do inputs+=(-i "${clips[$i]}"); chain+="[$i:a]aresample=48000,aformat=channel_layouts=stereo,apad=pad_dur=$gap[c$i];"; done
  for i in "${!clips[@]}"; do chain+="[c$i]"; done
  ffmpeg -loglevel error -y "${inputs[@]}" -filter_complex "${chain}concat=n=${#clips[@]}:v=0:a=1[a]" -map '[a]' "$a"
  A=$(dur "$a"); V=$(dur "$v")
  F=$(python3 -c "print(min(1.6, max(0.6, $A / $V)))")
  printf 'section %s (%s clips): narration %5.1fs, scene %5.1fs, speed x%.2f\n' "$n" "${#clips[@]}" "$A" "$V" "$(python3 -c "print(1/$F)")"
  ffmpeg -loglevel error -y -i "$v" -i "$a" -filter_complex \
    "[0:v]setpts=$F*PTS,tpad=stop_mode=clone:stop_duration=120,trim=duration=$A,fps=30,scale=1920:1080,format=yuv420p[v];[1:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration=$A[a]" \
    -map '[v]' -map '[a]' -c:v libx264 -preset medium -crf 18 -c:a aac -b:a 192k "$out/seg$n.mp4"
  echo "file '$out/seg$n.mp4'" >>"$list"
done
ffmpeg -loglevel error -y -f concat -safe 0 -i "$list" -c copy -movflags +faststart "$final"
ffprobe -v error -show_entries stream=codec_type,width,height -show_entries format=duration -of compact "$final"
python3 - "$final" <<'PY'
import subprocess, sys
d = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", sys.argv[1]]))
print(f"{sys.argv[1]}: {int(d // 60)}:{d % 60:04.1f}", "OK (2:00-4:00)" if 120 <= d <= 240 else "OUTSIDE 2:00-4:00: ETHGlobal rejects it")
PY
