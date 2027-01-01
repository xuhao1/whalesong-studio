# Local pitch (PR 1)

Pitch is a **local, optional view of an already recorded baseline**, not a speech
request. Narrator `tts.narratorPitchSemitones` and character
`voiceProfile.pitchSemitones` accept half steps from **−4 to +2**. The original
recording stays selected and unmodified. Pitch 0 returns original bytes without
Python, NumPy, WAV normalization or a provider call. Missing/skipped recordings
do not become synthesis work. A local failure never buys replacement speech.

## Installation and portability

Install Python 3.10+ and NumPy yourself, for example in your own virtual
environment with `python -m pip install -r python/requirements.txt`. Nothing in
this plugin installs dependencies or invokes a global package manager.
`WHALESONG_PITCH_PYTHON` selects an interpreter executable; the default is
`python3` on POSIX and `python` on Windows. The low-level `renderPitchWav` API
also accepts `{ python }`, which takes precedence over the environment. The
selector treats executable names/paths as one argument, never as shell text;
paths with spaces work without embedding quotes in the setting. The worker uses
Python isolated mode (`-I`): install NumPy into that interpreter's environment
(e.g. your own virtual environment), not only its user-site directory.

`runtimePrograms({python, ffmpeg})` also resolves FFmpeg from its explicit
option, `WHALESONG_FFMPEG`, or `ffmpeg`. This independent renderer reads/writes
WAV directly and **does not require or invoke FFmpeg**. Other media pipelines
remain responsible for their own FFmpeg configuration. No OS/architecture gate,
absolute system interpreter, environment, wheel or native executable is shipped.
Missing Python or NumPy produces an explicit nonzero-pitch error; pitch 0 still
works. Cancellation terminates the owned process (POSIX process group, Windows
direct child; the Python worker spawns no descendants).

### Source assets and packaging (integrator contract)

Ship the root `python/` directory as source-only package files, alongside `lib/`.
The bundled host chunks resolve **`../../python/pitch.py` relative to
`lib/chunks/`** (also valid from `lib/pitch/`); source tests fall back to
`../../../python/pitch.py` relative to `src/core/pitch/`. Preserve this layout in
stage builds too, copying only the three source/documentation files, never a
virtual environment or Python bytecode. `python` must be included in package
files. The parent owns package/build changes; the pitch contribution itself does
not modify those files.

## DSP and guard contracts

The newly authored NumPy DSP first resamples by `2 ** (semitones / 12)` (Fourier
low-pass spectrum resizing), then restores duration with waveform-similarity
overlap-add: 40 ms grains, 50% overlap, normalized cross-correlation within
±10 ms of nominal analysis positions, and squared-sine weighted synthesis.
This is an independent implementation of public mathematical techniques, not a
copy of the original handoff DSP. NumPy is the only non-stdlib dependency; SciPy
is unnecessary. Output is mono PCM16 at 24 kHz with **exactly the input frame
count**, including non-hop-aligned lengths. This is not a formant-preserving
voice conversion system; extreme shifts or transient material may have audible
artifacts. Synthetic f0 tests do not establish perceptual quality on real speech.

Nonzero input must be a complete bounded PCM16 mono 24 kHz RIFF WAV. Jobs take
immutable byte snapshots before awaiting, admit at most two active workers and
16 waiters, reject sources over ten minutes, and have a 180-second end-to-end
deadline including waiting. Work directories are private and checked before
cleanup. Runtime calls use no shell.

Asset guards reject traversal, escaping physical/symlink paths and derived
pitch assets used as baselines. Authoritative profile, owner, line, peer-sharing,
source bytes and imported proof identities are rechecked before and after local
work and on cache hits. Cache keys bind raw SHA-256, renderer version, pitch and
PCM geometry; cached and published bytes are rehashed. Native selected takes
require a completed operation scoped to project/chapter/line, the current
speech recipe, selected take path and exact journal raw SHA-256. Imported legacy
audio requires verified migration membership plus either exact raw bytes or
the pinned historical trim/level publication transform. Shared baselines with
incompatible owner pitches fail closed. Compatibility projections are never
inputs to a paid request.

## Source provenance and licensing

The repository is public upstream 0.1.8, LGPL-3.0-or-later. Pitch integration
ports `audible.mjs`, `config.mjs`, `legacy.mjs`, and `imported-legacy.mjs` from the
provided pitch-revisit JavaScript source modules; imports now reference normal
source APIs. The reference renderer's WAV validation, bounded admission and
cancellation scaffolding is retained, with portable execution replacing its
Linux-only runtime pipeline. Projection and audition-proof helpers were ported
as a narrowly selected pitch-only set of functions from the reference bundled
module into `projection.mjs`; no compiled chunk is distributed or imported.
Native baseline verification is additionally tightened to disallow bypass via
a coincidentally matching legacy render hash.

The handoff Python DSP had **unverified license provenance**. It and its vendored
environment were **not read or copied**. `python/pitch.py` was freshly authored
here under LGPL-3.0-or-later. This is not a legal/provenance claim about the
handoff. `python/THIRD_PARTY.md` records NumPy's BSD-3-Clause provenance and
separate installed-distribution notices. No third-party DSP source is vendored.

## Offline verification

Run `WHALESONG_PITCH_PYTHON=/path/to/your/python npm test -- tests/pitch-native-*.test.ts`.
Renderer tests probe NumPy availability without installing anything; DSP-specific
tests explicitly skip if absent. Asset/projection tests mock local DSP where
appropriate and use synthetic in-memory projects, not real books. They cover
zero identity, narrator/character ownership, source/profile and cache tampering,
raw native take validation, mixed-owner rejection, no paid fallback, queue bounds,
missing runtimes, cancellation, exact frames and synthetic f0 at both bounds.
No provider credentials, ADC/profile changes, paid calls or private audio are
needed. Parent integration must additionally run the full check/stage build and
verify packaged asset layout; never build directly into the running `lib/`.
