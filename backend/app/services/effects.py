"""Mix-level effects: transition presets, vocal de-bleed, loudness matching. Pure numpy/scipy, deterministic."""
from __future__ import annotations

import numpy as np
from scipy.ndimage import uniform_filter1d
from scipy.signal import butter, istft, lfilter, lfilter_zi, sosfilt, stft

CUT_RAMP_SEC = 0.005
MAX_MATCH_DB = 12.0


# ---------------------------------------------------------------- transitions
def swap_gain(n: int, sr: int, bar_sec: float, marker_bar: float, length_bars: float, preset: str,
              incoming: bool) -> np.ndarray | None:
    """Per-sample gain that hands the mix from track A (outgoing) to B (incoming) ending at the marker.

    cut: instant swap at the marker. crossfade: equal-power fade over the `length_bars` before the marker.
    Returns None for presets that do not gate tracks.
    """
    if preset not in ("cut", "crossfade"):
        return None
    end = (marker_bar - 1) * bar_sec * sr
    width = max(CUT_RAMP_SEC * sr, length_bars * bar_sec * sr) if preset == "crossfade" else CUT_RAMP_SEC * sr
    start = end - width if preset == "crossfade" else end - width / 2
    x = np.clip((np.arange(n) - start) / width, 0.0, 1.0)
    g = np.sin(x * np.pi / 2) if incoming else np.cos(x * np.pi / 2)
    return g.astype(np.float32)


def filter_sweep(mix: np.ndarray, sr: int, start: int, end: int, f0: float = 60.0, f1: float = 5000.0) -> None:
    """In place: high-pass the mix with a cutoff rising exponentially from f0 to f1 (a riser into the drop)."""
    start, end = max(0, start), min(len(mix), end)
    if end - start < 2048:
        return
    block = 2048
    for ch in range(mix.shape[1]):
        zi = None
        for s in range(start, end, block):
            e = min(s + block, end)
            frac = (s - start) / (end - start)
            fc = f0 * (f1 / f0) ** frac
            b, a = butter(2, fc / (sr / 2), btype="high")
            if zi is None:
                zi = lfilter_zi(b, a) * mix[s, ch]
            mix[s:e, ch], zi = lfilter(b, a, mix[s:e, ch], zi=zi)


def drum_roll(n: int, sr: int, bar_sec: float, marker_bar: float, length_bars: float) -> np.ndarray:
    """Noise snare-roll riser accelerating from 8ths to 32nds over `length_bars`, plus a low impact on the marker."""
    out = np.zeros((n, 2), dtype=np.float32)
    rng = np.random.default_rng(1234)  # fixed seed: renders stay deterministic (NFR-03)
    end = (marker_bar - 1) * bar_sec * sr
    start = max(0.0, end - length_bars * bar_sec * sr)
    beat = bar_sec / 4 * sr
    pos = start
    while pos < end - 64:
        frac = (pos - start) / max(end - start, 1)
        step = beat / 2 * (1 - 0.75 * frac)  # 8th -> 32nd
        ln = int(min(0.07 * sr, step * 1.2, n - pos))
        if ln <= 0:
            break
        noise = np.diff(rng.standard_normal(ln + 1)) * np.exp(-np.arange(ln) / (0.02 * sr))
        out[int(pos):int(pos) + ln] += (0.1 + 0.4 * frac) * noise[:, None].astype(np.float32)
        pos += step
    ln = int(min(0.5 * sr, max(n - end, 0)))
    if ln > 0:
        t = np.arange(ln) / sr
        out[int(end):int(end) + ln] += (0.5 * np.sin(2 * np.pi * 55 * t) * np.exp(-t * 9))[:, None].astype(np.float32)
    return out


# ---------------------------------------------------------------- vocal de-bleed
def spectral_gate(audio: np.ndarray, sr: int, reduction_db: float = 14.0, floor_pct: float = 20.0,
                  nfft: int = 2048) -> np.ndarray:
    """Attenuate time-frequency bins that sit near each frequency's noise floor (drum / synth bleed between phrases).

    The gate is derived from the mid signal so the stereo image of the vocal is untouched.
    """
    hop_overlap = nfft * 3 // 4
    mid = audio.mean(axis=1)
    _, _, Z = stft(mid, sr, nperseg=nfft, noverlap=hop_overlap)
    mag = np.abs(Z)
    floor = np.percentile(mag, floor_pct, axis=1, keepdims=True)
    mask = np.clip(mag / (floor * 4 + 1e-12), 0.0, 1.0) ** 2
    mask = np.maximum(uniform_filter1d(mask, size=5, axis=1), 10 ** (-reduction_db / 20))
    out = np.empty_like(audio)
    for ch in range(audio.shape[1]):
        _, _, Zc = stft(audio[:, ch], sr, nperseg=nfft, noverlap=hop_overlap)
        _, y = istft(Zc * mask, sr, nperseg=nfft, noverlap=hop_overlap)
        y = y[: len(audio)]
        out[: len(y), ch] = y
        out[len(y):, ch] = 0.0
    return out.astype(np.float32)


def denoise(audio: np.ndarray, sr: int, reduction_db: float = 18.0, quiet_pct: float = 10.0,
            strength: float = 1.6, nfft: int = 2048) -> np.ndarray:
    """Stationary noise reduction by spectral subtraction (hiss, room tone, amp hum on live vocal recordings).

    The noise profile is the average spectrum of the quietest `quiet_pct`% of frames, so it needs no clean
    lead-in. Gain never drops below `reduction_db`, which avoids the watery artefacts of full subtraction.
    """
    overlap = nfft * 3 // 4
    mid = audio.mean(axis=1)
    _, _, Z = stft(mid, sr, nperseg=nfft, noverlap=overlap)
    mag = np.abs(Z)
    energy = mag.sum(axis=0)
    quiet = energy <= np.percentile(energy, quiet_pct)
    profile = mag[:, quiet].mean(axis=1, keepdims=True)
    gain = np.clip(1.0 - strength * profile / (mag + 1e-12), 10 ** (-reduction_db / 20), 1.0)
    gain = uniform_filter1d(gain, size=3, axis=1)
    out = np.empty_like(audio)
    for ch in range(audio.shape[1]):
        _, _, Zc = stft(audio[:, ch], sr, nperseg=nfft, noverlap=overlap)
        _, y = istft(Zc * gain, sr, nperseg=nfft, noverlap=overlap)
        y = y[: len(audio)]
        out[: len(y), ch] = y
        out[len(y):, ch] = 0.0
    return out.astype(np.float32)


def dereverb(audio: np.ndarray, sr: int, strength: float = 1.0, t60: float = 0.5, tail_ms: float = 60.0,
             reduction_db: float = 18.0, nfft: int = 2048) -> np.ndarray:
    """Suppress the late reverb tail of a vocal (room or plate sound that makes it hard to place in a mix).

    Late reverberation is modelled as the signal's own power from `tail_ms` earlier, decayed by the room's RT60
    (power falls 60 dB in `t60` seconds). Each time-frequency bin is turned down by the estimated tail share.
    """
    overlap = nfft * 3 // 4
    hop = nfft - overlap
    mid = audio.mean(axis=1)
    _, _, Z = stft(mid, sr, nperseg=nfft, noverlap=overlap)
    power = uniform_filter1d(np.abs(Z) ** 2, size=3, axis=0)
    lag = max(1, int(round(tail_ms / 1000 * sr / hop)))
    decay = 10 ** (-6.0 * (lag * hop / sr) / t60)
    tail = np.zeros_like(power)
    tail[:, lag:] = decay * power[:, :-lag]
    floor = 10 ** (-reduction_db / 20)
    gain = np.sqrt(np.clip(1.0 - strength * tail / (power + 1e-12), floor ** 2, 1.0))
    gain = uniform_filter1d(gain, size=3, axis=1)
    out = np.empty_like(audio)
    for ch in range(audio.shape[1]):
        _, _, Zc = stft(audio[:, ch], sr, nperseg=nfft, noverlap=overlap)
        _, y = istft(Zc * gain, sr, nperseg=nfft, noverlap=overlap)
        y = y[: len(audio)]
        out[: len(y), ch] = y
        out[len(y):, ch] = 0.0
    return out.astype(np.float32)


# ---------------------------------------------------------------- EQ
EQ_LOW_HZ, EQ_MID_HZ, EQ_HIGH_HZ = 120.0, 1000.0, 6000.0


def _biquad(kind: str, f0: float, gain_db: float, sr: int, q: float = 0.707) -> np.ndarray:
    """One RBJ cookbook biquad as a second-order section."""
    a_ = 10 ** (gain_db / 40)
    w = 2 * np.pi * f0 / sr
    cw, sw = np.cos(w), np.sin(w)
    alpha = sw / (2 * q)
    if kind == "peak":
        b = [1 + alpha * a_, -2 * cw, 1 - alpha * a_]
        a = [1 + alpha / a_, -2 * cw, 1 - alpha / a_]
    else:
        beta = 2 * np.sqrt(a_) * alpha
        if kind == "low":
            b = [a_ * ((a_ + 1) - (a_ - 1) * cw + beta), 2 * a_ * ((a_ - 1) - (a_ + 1) * cw), a_ * ((a_ + 1) - (a_ - 1) * cw - beta)]
            a = [(a_ + 1) + (a_ - 1) * cw + beta, -2 * ((a_ - 1) + (a_ + 1) * cw), (a_ + 1) + (a_ - 1) * cw - beta]
        else:
            b = [a_ * ((a_ + 1) + (a_ - 1) * cw + beta), -2 * a_ * ((a_ - 1) + (a_ + 1) * cw), a_ * ((a_ + 1) + (a_ - 1) * cw - beta)]
            a = [(a_ + 1) - (a_ - 1) * cw + beta, 2 * ((a_ - 1) - (a_ + 1) * cw), (a_ + 1) - (a_ - 1) * cw - beta]
    return np.array([[b[0] / a[0], b[1] / a[0], b[2] / a[0], 1.0, a[1] / a[0], a[2] / a[0]]])


def three_band_eq(audio: np.ndarray, sr: int, low_db: float = 0.0, mid_db: float = 0.0, high_db: float = 0.0) -> np.ndarray:
    """Low shelf @120 Hz, mid bell @1 kHz, high shelf @6 kHz. Untouched bands cost nothing."""
    sections = []
    if low_db:
        sections.append(_biquad("low", EQ_LOW_HZ, low_db, sr))
    if mid_db:
        sections.append(_biquad("peak", EQ_MID_HZ, mid_db, sr, q=0.7))
    if high_db:
        sections.append(_biquad("high", EQ_HIGH_HZ, high_db, sr))
    if not sections:
        return audio
    return sosfilt(np.vstack(sections), audio, axis=0).astype(np.float32)


# ---------------------------------------------------------------- loudness
def loudness_match_gains(lufs: dict[str, float | None], max_db: float = MAX_MATCH_DB) -> dict[str, float]:
    """Gain in dB per track that brings every track to the group's mean loudness. Unknown loudness is left alone."""
    known = {k: v for k, v in lufs.items() if v is not None}
    if len(known) < 2:
        return {}
    target = float(np.mean(list(known.values())))
    return {k: round(float(np.clip(target - v, -max_db, max_db)), 2) for k, v in known.items()}
