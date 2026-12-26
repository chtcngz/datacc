#!/bin/sh
# Builds datacc for people's own computers (cmd/app) into a folder:
#   datacc-desktop.exe   Windows, in a window of its own
#   datacc-browser.exe   Windows, in the browser
#   datacc-browser-<system>-<arch>.tar.gz   macOS and Linux, in the browser
# Run from the repository root after `npm run build` in web/.
# Usage: scripts/build-apps.sh <version, such as 0.17.0> <folder>
set -eu
version=$1
out=$2
if ! grep -q 'assets/' internal/api/dist/index.html; then
  echo "The frontend is not built: run npm run build in web/ first." >&2
  exit 1
fi
mkdir -p "$out"
out=$(cd "$out" && pwd)

build() { # os, arch, where it shows itself, file, extra linker flags
  CGO_ENABLED=0 GOOS=$1 GOARCH=$2 go build -trimpath \
    -ldflags "-s -w -X main.Version=$version -X main.Show=$3 ${5:-}" -o "$4" ./cmd/app
}

# The icon, the version and the manifest of the Windows program, which go build takes from the folder.
trap 'rm -f cmd/app/rsrc_windows_*.syso' EXIT
(cd cmd/app && go run github.com/tc-hib/go-winres@v0.3.3 make --in winres/winres.json --arch amd64 \
  --file-version "$version.0" --product-version "$version.0")
build windows amd64 window "$out/datacc-desktop.exe" "-H windowsgui"
build windows amd64 browser "$out/datacc-browser.exe" "-H windowsgui"

for target in darwin/arm64 darwin/amd64 linux/amd64 linux/arm64; do
  os=${target%/*}
  arch=${target#*/}
  name=$os
  [ "$os" = darwin ] && name=macos
  dir=$(mktemp -d)
  build "$os" "$arch" browser "$dir/datacc"
  cp LICENSE "$dir/"
  tar -C "$dir" -czf "$out/datacc-browser-$name-$arch.tar.gz" datacc LICENSE # keeps it executable
  rm -rf "$dir"
done
(cd "$out" && sha256sum datacc-* > SHA256SUMS.txt)
ls -l "$out"
