#!/bin/sh
# Builds the image for each platform it is published for and checks that the binary inside is of that
# platform's architecture (its ELF header's e_machine). Run from the repository root; needs buildx.
set -eu
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
check() { # arch, e_machine (little endian)
  docker buildx build --platform "linux/$1" --output "type=local,dest=$out/$1" .
  got=$(od -An -tx1 -j18 -N2 "$out/$1/datacc" | tr -d ' \n')
  if [ "$got" != "$2" ]; then
    echo "::error::the linux/$1 image holds a binary of another architecture (e_machine $got, want $2)"
    exit 1
  fi
  echo "linux/$1: ok"
}
check amd64 3e00
check arm64 b700
