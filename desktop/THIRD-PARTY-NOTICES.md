# Bundled components

- Electron 45.2.3: MIT; Chromium and Node notices are included alongside the executable.
- Sharp 0.35.5: Apache-2.0; libvips and its notices remain in the bundled npm packages.
- Python 3.13 embeddable runtime: PSF license, included in runtime/python/LICENSE.txt.
- edge-tts 7.3.1: LGPL-3.0, source and package license included in runtime/python/Lib/site-packages.
- FFmpeg 9.0 full build from Gyan: GPL v3; license, build configuration and source information included in runtime/ffmpeg.

FFmpeg runs as a separate executable. Its sources and dependency/build instructions are provided by https://www.gyan.dev/ffmpeg/builds/ and https://github.com/GyanD/codexffmpeg . This build identifies its source as https://github.com/FFmpeg/FFmpeg/commit/d32b387f2b . The complete build configuration is included in runtime/ffmpeg/README.txt.

Python runtime: https://www.python.org/downloads/windows/
edge-tts source: https://github.com/rany2/edge-tts
Electron: https://www.electronjs.org/

Online synthesis is supplied by the corresponding online service, not an offline voice model. This application does not provide API credits or supplier accounts.
