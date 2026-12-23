#!/bin/sh
# Runs the headless standalone (debug build, so nih-plug's allocation assertions are active) against
# a bundle on a silent "dummy" audio backend, and fails if the audio thread allocates or the bundle
# never loads. macOS/Linux.   usage: tools/standalone_smoke.sh [bundle_dir] [tempo] [seconds]
set -e
cd "$(dirname "$0")/.."
BUNDLE=${1:-../projects/collect_money/renders/bundle_fulltest_bundle}
TEMPO=${2:-140}
SECS=${3:-10}
BUNDLE=$(cd "$BUNDLE" && pwd)
cargo build --features headless --bin tvr_mashup_player_standalone 2>&1 | grep -E "^error" && exit 1 || true
HOME_DIR=$(mktemp -d)
trap 'rm -rf "$HOME_DIR"' EXIT
mkdir -p "$HOME_DIR/Documents/TVR Mashup Studio/Plugin"
ln -s "$BUNDLE" "$HOME_DIR/Documents/TVR Mashup Studio/Plugin/current"
LOG="$HOME_DIR/run.log"
HOME="$HOME_DIR" ./target/debug/tvr_mashup_player_standalone --backend dummy --tempo "$TEMPO" >"$LOG" 2>&1 &
PID=$!
sleep "$SECS"
kill -9 $PID 2>/dev/null || true
wait $PID 2>/dev/null || true
grep -q "loaded .* stems" "$LOG" || { echo "FAIL: bundle never loaded"; cat "$LOG"; exit 1; }
if grep -q "assert_no_alloc" "$LOG"; then echo "FAIL: the audio thread allocated"; grep -m1 -A40 "assert_no_alloc" "$LOG"; exit 1; fi
grep "loaded .* stems" "$LOG"
echo "OK: ran ${SECS}s at ${TEMPO} BPM with no audio-thread allocations"
