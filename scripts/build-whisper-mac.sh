#!/usr/bin/env bash
set -euo pipefail

source=$1
archive=$2
work=$(mktemp -d)
flags="-Werror=unguarded-availability-new -ffile-prefix-map=$(cd "$source" && pwd)=."

cmake -S "$source" -B "$work/build" \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=13.0 \
  -DCMAKE_C_FLAGS="$flags" \
  -DCMAKE_CXX_FLAGS="$flags" \
  -DBUILD_SHARED_LIBS=OFF \
  -DWHISPER_BUILD_TESTS=OFF \
  -DWHISPER_BUILD_SERVER=OFF \
  -DGGML_NATIVE=OFF \
  -DGGML_CCACHE=OFF \
  -DGGML_OPENMP=OFF \
  -DGGML_METAL=OFF \
  -DGGML_BLAS=OFF ${EXTRA:-}
cmake --build "$work/build" --target whisper-cli --parallel "$(sysctl -n hw.ncpu)"

mkdir "$work/pack"
program="$work/pack/whisper-cli"
cp "$work/build/bin/whisper-cli" "$program"
cp "$source/LICENSE" "$work/pack/LICENSE"
strip "$program"
codesign --force --sign - --identifier whisper-cli "$program"
codesign --verify --strict "$program"

if [ "${CHECK:-yes}" = yes ]; then
  "$program" --version
  otool -L "$program"
  if otool -L "$program" | tail -n +2 | grep -vE '^\s+(/usr/lib/|/System/Library/)'; then
    echo "It needs a library that macOS does not have." >&2
    exit 1
  fi
  vtool -show-build "$program" | tee "$work/target"
  grep -qE 'minos 13\.0$' "$work/target"
  if nm -u "$program" | grep 'NEWLAPACK'; then
    echo "It needs functions of macOS 13.3." >&2
    exit 1
  fi
fi

find "$work/pack" -exec touch -t 202601010000 {} +
COPYFILE_DISABLE=1 tar -cf - --uid 0 --gid 0 --numeric-owner -C "$work/pack" LICENSE whisper-cli | gzip -9n > "$archive"
stat -f '%z bytes' "$archive" "$program"
shasum -a 256 "$archive"
