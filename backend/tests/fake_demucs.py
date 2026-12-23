"""Stand-in for `python -m demucs.separate` so tests need no torch."""
import os, shutil, sys, time
from pathlib import Path

args = sys.argv[1:]
out = Path(args[args.index("-o") + 1])
wav = Path(args[-1])
delay = float(os.environ.get("FAKE_DEMUCS_SLEEP", "0"))
for pct in (10, 50, 90):
    sys.stderr.write(f"\r {pct}%|#####|")
    sys.stderr.flush()
    time.sleep(delay)
d = out / "htdemucs"
d.mkdir(parents=True, exist_ok=True)
for stem in ("drums", "bass", "vocals", "other"):
    shutil.copy(wav, d / f"{stem}.wav")
