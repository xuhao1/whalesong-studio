# Python pitch provenance

`pitch.py` is an independently authored implementation for this contribution,
licensed **LGPL-3.0-or-later**, like the containing project (see root LICENSE and
COPYING). It implements public mathematical techniques: Fourier resampling,
normalized waveform correlation, and weighted overlap-add. It does not derive
from the unverified-license handoff `pitch.py`, which was not read or copied.
No claim is made about the handoff's license or provenance.

No third-party Python implementation, virtual environment, wheel, executable,
or project audio is vendored. Users install NumPy separately. NumPy is licensed
under BSD-3-Clause; upstream source and license:
https://github.com/numpy/numpy and
https://github.com/numpy/numpy/blob/main/LICENSE.txt . The installed NumPy wheel
can carry additional dependency notices (including numerical libraries); users
must preserve those distribution notices if redistributing that dependency.
SciPy and FFmpeg are not needed by this DSP. This project does not license or
redistribute users' separately installed interpreters or numerical dependencies.
