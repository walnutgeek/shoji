#!/usr/bin/env bash
# Sets the version and the two sha256s in walnutgeek/homebrew-tap's Casks/shoji.rb (#38), from a
# release's SHA256SUMS. release.yml's tap job runs it after publish, for tags that aren't
# prereleases; run it by hand to point the cask at another release.
#
#   scripts/bump-cask.sh <Casks/shoji.rb> <vX.Y.Z> <SHA256SUMS>
#
# The cask must keep its `version "…"`, `arm:   "…"` and `intel: "…"` lines as they are: this
# rewrites only those.
set -euo pipefail
[[ $# -eq 3 ]] || { echo "usage: $0 <Casks/shoji.rb> <vX.Y.Z> <SHA256SUMS>" >&2; exit 2; }
cask=$1 tag=$2 sums=$3
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "not a release tag: $tag" >&2; exit 2; }
version=${tag#v}
sum() {
  local s
  s=$(awk -v f="Shoji-$version-$1.zip" '$2 == f || $2 == "*"f { print $1 }' "$sums")
  [[ "$s" =~ ^[0-9a-f]{64}$ ]] || { echo "no sha256 for Shoji-$version-$1.zip in $sums" >&2; exit 1; }
  printf '%s' "$s"
}
arm=$(sum arm64) intel=$(sum x64)
for re in '^  version "[^"]*"$' '^  sha256 arm: +"[0-9a-f]*",$' '^ +intel: "[0-9a-f]*"$'; do
  [[ $(grep -cE "$re" "$cask") -eq 1 ]] || { echo "$cask has no single line matching $re" >&2; exit 1; }
done
sed -E -i.bak \
  -e "s/^  version \"[^\"]*\"$/  version \"$version\"/" \
  -e "s/^(  sha256 arm: +)\"[0-9a-f]*\",$/\1\"$arm\",/" \
  -e "s/^( +intel: )\"[0-9a-f]*\"$/\1\"$intel\"/" \
  "$cask"
rm -f "$cask.bak"
echo "$cask → $version (arm64 ${arm:0:12}…, x64 ${intel:0:12}…)"
