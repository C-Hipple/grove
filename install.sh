#!/bin/sh
# Installs the packaged `grove` command from Grove's own GitHub releases:
#   curl -fsSL https://raw.githubusercontent.com/C-Hipple/grove/main/install.sh | sh
# Append `-s -- 1.2.3` to install an exact version.
set -eu

RELEASES=https://github.com/C-Hipple/grove/releases

fail() {
  printf 'grove install: %s\n' "$*" >&2
  exit 1
}

fetch() {
  curl -fL --proto '=https' --retry 3 "$@"
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi | cut -d ' ' -f 1
}

platform_key() {
  os=$(uname -s)
  arch=$(uname -m)
  case $os in
    Linux) os=linux ;;
    Darwin)
      os=darwin
      # A shell running under Rosetta reports x86_64 on Apple silicon.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then arch=arm64; fi
      ;;
    *) fail "there is no build for $os. On Windows, run this inside WSL." ;;
  esac
  case $arch in
    x86_64 | amd64) arch=x64 ;;
    aarch64) arch=arm64 ;;
  esac
  printf '%s-%s\n' "$os" "$arch"
}

# Everything runs from here, so a script cut off mid-download does nothing.
main() {
  requested=${1:-}
  requested=${requested#v}
  key=$(platform_key)

  if [ -n "$requested" ]; then
    checksums_url=$RELEASES/download/v$requested/SHA256SUMS
  else
    checksums_url=$RELEASES/latest/download/SHA256SUMS
  fi
  checksums=$(fetch -sS "$checksums_url") ||
    fail "could not read the ${requested:-latest} release. See $RELEASES for what is published."

  line=$(printf '%s\n' "$checksums" | grep -m 1 -E "^[0-9a-f]{64} [ *]grove-[0-9][0-9A-Za-z.-]*-$key\.tar\.gz\$") ||
    fail "that release has no build for $key. Build Grove from source instead: https://github.com/C-Hipple/grove"
  expected=${line%% *}
  archive=${line#* ?}
  version=${archive#grove-}
  version=${version%"-$key.tar.gz"}

  # The layout `grove update` keeps, so it finds this version already downloaded. See pinnedRuntime.ts.
  versions=${T3CODE_HOME:-$HOME/.t3}/grove-runtime/versions
  target=$versions/$version

  if [ "$(cat "$target/.install-complete" 2>/dev/null || true)" != "$version" ]; then
    mkdir -p "$versions"
    staging=$(mktemp -d "$versions/.staging-XXXXXX")
    trap 'rm -rf "$staging"' EXIT
    trap 'exit 1' HUP INT TERM

    printf 'Downloading Grove %s for %s...\n' "$version" "$key"
    fetch --progress-bar -o "$staging/archive" "$RELEASES/download/v$version/$archive" ||
      fail "could not download $archive."
    [ "$(sha256 "$staging/archive")" = "$expected" ] ||
      fail "$archive does not match its published checksum. Nothing was installed."

    mkdir "$staging/$version"
    tar -xzf "$staging/archive" -C "$staging/$version" --strip-components=1 ||
      fail "could not unpack $archive."
    "$staging/$version/grove" --version >/dev/null ||
      fail "Grove $version does not run on this computer. Nothing was installed."
    printf '%s\n' "$version" >"$staging/$version/.install-complete"

    rm -rf "$target"
    mv "$staging/$version" "$target"
  fi

  # Backs up the database, links ~/.local/bin/grove and restarts a running Grove.
  "$target/grove" update "$version" </dev/null

  case :$PATH: in
    *":$HOME/.local/bin:"*) printf '\nRun `grove` to start.\n' ;;
    *) printf '\nAdd %s to your PATH, then run `grove` to start.\n' "$HOME/.local/bin" ;;
  esac
}

main "$@"
