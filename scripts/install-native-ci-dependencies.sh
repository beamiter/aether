#!/usr/bin/env bash
set -euo pipefail

# Keep the runner's signed Ubuntu sources and its cloud-local mirror. APT
# spends its retries on one mirror before trying the next.
network=(-o Acquire::Retries=1 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15)
sudo apt-get "${network[@]}" -o APT::Update::Error-Mode=any update
sudo apt-get "${network[@]}" install --yes --no-install-recommends "$@"
