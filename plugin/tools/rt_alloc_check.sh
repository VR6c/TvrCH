#!/bin/sh
# Verifies the audio-thread playback path makes zero heap allocations (macOS).
set -e
cd "$(dirname "$0")/.."
OUT=target/rt_alloc
mkdir -p "$OUT"
clang -dynamiclib -o "$OUT/libmalloc_count.dylib" tools/malloc_count.c
BIN=$(cargo test --test rt_alloc --no-run --message-format=json 2>/dev/null | python3 -c "
import sys, json
for line in sys.stdin:
    m = json.loads(line)
    if m.get('reason') == 'compiler-artifact' and m.get('executable') and m['target']['name'] == 'rt_alloc':
        print(m['executable'])")
DYLD_INSERT_LIBRARIES="$OUT/libmalloc_count.dylib" "$BIN" --ignored --nocapture
