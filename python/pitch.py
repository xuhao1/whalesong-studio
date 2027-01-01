# SPDX-License-Identifier: LGPL-3.0-or-later
"""Independent NumPy WSOLA pitch shifter, authored for this source contribution.

No handoff DSP code is used. Resample by pitch ratio, then restore the exact
original duration with waveform-similarity overlap-add (WSOLA). See provenance
and mathematical description in docs/local-pitch.md. Input/output: PCM16 mono
24 kHz WAV. Only Python stdlib and user-installed NumPy are required.
"""
import math
import sys
import wave


def shift(samples, semitones, np):
    count = len(samples)
    if not count:
        raise ValueError("nonempty audio required")
    factor = 2.0 ** (semitones / 12.0)
    # Bandlimited periodic Fourier resampling: copy low-frequency bins and
    # handle the even-length Nyquist bin explicitly. No SciPy implementation.
    size = max(1, round(count / factor))
    spectrum = np.fft.rfft(samples)
    bins = min(count, size) // 2 + 1
    resized = np.zeros(size // 2 + 1, dtype=np.complex128)
    resized[:bins] = spectrum[:bins]
    common = min(count, size)
    if common % 2 == 0:
        if size < count:
            resized[common // 2] *= 2
        elif count < size:
            resized[common // 2] *= 0.5
    pitched = np.fft.irfft(resized, n=size) * (size / count)
    # 40 ms grains, 50% overlap, +/- 10 ms similarity search. The nominal
    # analysis positions are tied to output time (never accumulated drift).
    window = 960
    hop = window // 2
    search = 240
    padded = np.pad(pitched, (window, window * 2))
    result = np.zeros(count + window * 2, dtype=np.float64)
    weights = np.zeros_like(result)
    taper = np.sin(np.pi * (np.arange(window) + 0.5) / window) ** 2
    previous = None
    for out_at in range(0, count + hop, hop):
        nominal = window + round(out_at * size / count)
        nominal = min(max(window, nominal), len(padded) - window)
        chosen = nominal
        if previous is not None:
            target = previous[hop:]
            lo = max(0, nominal - search)
            hi = min(len(padded) - window, nominal + search)
            # Correlation is normalized to avoid selecting merely louder grains.
            span = padded[lo:hi + hop]
            correlations = np.correlate(span, target, mode='valid')
            energies = np.convolve(span * span, np.ones(hop), mode='valid')
            scores = correlations / np.sqrt(np.maximum(energies * np.dot(target, target), 1e-24))
            # Silence uses nominal position rather than the first tied candidate.
            if np.dot(target, target) > 1e-12:
                chosen = lo + int(np.argmax(scores))
        grain = padded[chosen:chosen + window]
        result[out_at:out_at + window] += grain * taper
        weights[out_at:out_at + window] += taper
        previous = grain
    return result[:count] / np.maximum(weights[:count], 1e-12)


def main():
    if len(sys.argv) != 4:
        raise ValueError('usage: pitch.py INPUT.wav OUTPUT.wav SEMITONES')
    source, destination, value = sys.argv[1:]
    semitones = float(value)
    if not math.isfinite(semitones) or not -4 <= semitones <= 2 or not (semitones * 2).is_integer():
        raise ValueError('pitch must be -4 to +2 semitones in half steps')
    # Identity remains dependency-free and byte-for-byte, including metadata.
    if semitones == 0:
        with open(source, 'rb') as stream:
            raw = stream.read()
        with open(destination, 'xb') as stream:
            stream.write(raw)
        return
    try:
        import numpy as np
    except ImportError as error:
        raise RuntimeError('Local pitch requires NumPy in the configured Python interpreter; install python/requirements.txt yourself') from error
    with wave.open(source, 'rb') as stream:
        if (stream.getnchannels(), stream.getsampwidth(), stream.getframerate(), stream.getcomptype()) != (1, 2, 24000, 'NONE'):
            raise ValueError('nonzero pitch requires mono PCM16 WAV at 24000 Hz')
        frames = stream.getnframes()
        if not 0 < frames <= 24000 * 600:
            raise ValueError('audio must be nonempty and at most ten minutes')
        raw = stream.readframes(frames)
        if len(raw) != frames * 2:
            raise ValueError('incomplete PCM data')
    samples = np.frombuffer(raw, dtype='<i2').astype(np.float64) / 32768.0
    output = shift(samples, semitones, np)
    if not np.all(np.isfinite(output)):
        raise ValueError('nonfinite DSP output')
    encoded = np.clip(np.rint(output * 32768.0), -32768, 32767).astype('<i2').tobytes()
    with wave.open(destination, 'wb') as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(24000)
        stream.writeframes(encoded)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(f'Local pitch failed: {error}', file=sys.stderr)
        sys.exit(1)
