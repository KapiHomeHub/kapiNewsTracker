#!/usr/bin/env bash
set -euo pipefail
RUNNER_TEMP="${RUNNER_TEMP:-/tmp}"
dir="$HOME/.cache/news-tracker"
mkdir -p "$dir"
model="$dir/model.gguf"
revision=bc640142c66e1fdd12af0bd68f40445458f3869b
sha=7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5
if ! echo "$sha  $model" | sha256sum --check --status 2>/dev/null; then
  curl --fail --location --retry 2 --max-time 300 \
    "https://huggingface.co/Qwen/Qwen3-4B-GGUF/resolve/$revision/Qwen3-4B-Q4_K_M.gguf?download=true" \
    --output "$RUNNER_TEMP/news-model.gguf"
  echo "$sha  $RUNNER_TEMP/news-model.gguf" | sha256sum --check
  mv "$RUNNER_TEMP/news-model.gguf" "$model"
fi
python -m pip install --only-binary=:all: numpy==2.2.6 diskcache==5.6.3 jinja2==3.1.6 typing-extensions==4.14.1
python -m pip install --only-binary=:all: --no-deps --index-url https://abetlen.github.io/llama-cpp-python/whl/cpu llama-cpp-python==0.3.23
