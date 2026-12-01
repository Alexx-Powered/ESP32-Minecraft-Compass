#!/usr/bin/env bash
set -euo pipefail
test_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_dir="$(cd -- "$test_dir/../.." && pwd)"
idf_dir="$(cd -- "${1:-${IDF_PATH:?Pass ESP-IDF directory or set IDF_PATH}}" && pwd)"
output_dir="$project_dir/build-host-tests"
mkdir -p -- "$output_dir/cmake-unix"
cd -- "$output_dir/cmake-unix"
cmake "-DIDF_PATH:PATH=$idf_dir" "-DCMAKE_RUNTIME_OUTPUT_DIRECTORY:PATH=$output_dir" "$test_dir"
cmake --build .
ctest --output-on-failure
