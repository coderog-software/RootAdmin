#!/bin/sh
# For maintainers: signs a release on your own computer (macOS or Linux), with a
# key that GitHub never sees (ADR 0050).
#
#   sh scripts/sign-release.sh key             once: make the key, print its public half
#   sh scripts/sign-release.sh v0.2.0          check the draft release, sign it, publish it
#   sh scripts/sign-release.sh --try v0.2.0    the same checks on any release; changes nothing
#
# Needs openssl and GitHub's gh (brew install gh; gh auth login), and the
# release's tag in this clone. ROOTADMIN_SIGNING_KEY names another key file.
set -eu

REPO="coderog-software/RootAdmin"
KEY="${ROOTADMIN_SIGNING_KEY:-$HOME/.rootadmin-release/signing-key.pem}"
HERE=$(cd "$(dirname "$0")" && pwd)

say() { printf '==> %s\n' "$*"; }
die() { printf 'sign-release: %s\n' "$*" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || die "openssl is missing"

make_key() {
  [ ! -e "$KEY" ] || die "$KEY exists already; it is not replaced"
  mkdir -p "$(dirname "$KEY")"
  chmod 0700 "$(dirname "$KEY")"
  umask 077
  # OpenSSL can make guessing the passphrase slower; macOS's LibreSSL cannot.
  slow=""
  case "$(openssl version)" in OpenSSL*) slow="-iter 1000000" ;; esac
  say "Choose a long passphrase for the signing key (you type it for every release)"
  # shellcheck disable=SC2086 # two words or none
  if ! openssl ecparam -name prime256v1 -genkey -noout | openssl pkcs8 -topk8 -v2 aes-256-cbc $slow -out "$KEY" \
    || [ ! -s "$KEY" ]; then
    rm -f "$KEY"
    die "no key was made"
  fi
  say "Once more, to print the public half"
  public=$(openssl pkey -in "$KEY" -pubout -outform DER | openssl base64 -A)
  [ -n "$public" ] || die "could not read $KEY with that passphrase; delete it and start again"
  echo
  echo "Private key: $KEY"
  echo "  Copy the file to a USB stick, and keep its passphrase in a password manager."
  echo "  Without them no installed panel accepts another update. Never print, commit"
  echo "  or paste the file, not even in a chat: then the key has to be replaced."
  echo
  echo "Public key, for RELEASE_KEYS in the repository (safe to share):"
  echo "$public"
}

TRY=0
case "${1:-}" in
  key) make_key; exit 0 ;;
  --try) TRY=1; shift ;;
esac
TAG="${1:-}"
printf '%s' "$TAG" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$' \
  || die "say which release, e.g. sh scripts/sign-release.sh v0.2.0"
command -v gh >/dev/null 2>&1 || die "GitHub's gh is missing: brew install gh, then gh auth login"
[ -r "$KEY" ] || die "no signing key at $KEY"
COMMIT=$(git -C "$HERE" rev-parse -q --verify "refs/tags/$TAG^{commit}") \
  || die "this clone has no tag $TAG; run this where you made the tag"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
gh release download "$TAG" --repo "$REPO" -p SHA256SUMS --dir "$TMP" \
  || die "could not download SHA256SUMS of $TAG. Has the Release workflow finished?"
grep -q " rootadmin-panel_${TAG#v}_linux_amd64.tar.gz\$" "$TMP/SHA256SUMS" \
  || die "SHA256SUMS is not the one of $TAG"

# What gets signed was built by this repository's Release workflow, from the
# commit this clone's own tag names.
say "Checking that the Release workflow built $TAG from $COMMIT"
gh attestation verify "$TMP/SHA256SUMS" --repo "$REPO" \
  --signer-workflow "$REPO/.github/workflows/release.yml" \
  --source-ref "refs/tags/$TAG" --source-digest "$COMMIT" --deny-self-hosted-runners >/dev/null \
  || die "GitHub's proof of where $TAG was built does not check out. Do not publish it."

say "Signing (asks for your key's passphrase)"
openssl dgst -sha256 -sign "$KEY" -out "$TMP/SHA256SUMS.sig" "$TMP/SHA256SUMS"

# Servers have to accept it: check against the keys in that tag's installer.
# shellcheck disable=SC2016 # the installer's own text, not to be expanded
KEYS=$(git -C "$HERE" show "$TAG:scripts/install.sh" | sed -n 's/^RELEASE_KEYS="${ROOTADMIN_RELEASE_KEYS:-\(.*\)}"$/\1/p')
[ "$TRY" = 0 ] || KEYS="${ROOTADMIN_RELEASE_KEYS:-$KEYS}"
ok=0
for key in $KEYS; do
  { echo "-----BEGIN PUBLIC KEY-----"
    echo "$key" | fold -w 64
    echo "-----END PUBLIC KEY-----"; } > "$TMP/key.pem"
  if openssl dgst -sha256 -verify "$TMP/key.pem" -signature "$TMP/SHA256SUMS.sig" "$TMP/SHA256SUMS" >/dev/null 2>&1; then ok=1; fi
done
[ "$ok" = 1 ] || die "the public half of $KEY is not in RELEASE_KEYS of $TAG: no server would accept this release"

if [ "$TRY" = 1 ]; then
  say "$TAG checks out. Nothing was uploaded or published."
  exit 0
fi
gh release upload "$TAG" "$TMP/SHA256SUMS.sig" --repo "$REPO" --clobber
gh release edit "$TAG" --repo "$REPO" --draft=false >/dev/null
say "$TAG is signed and published: https://github.com/$REPO/releases/tag/$TAG"
