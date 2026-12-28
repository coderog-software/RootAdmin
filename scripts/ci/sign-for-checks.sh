#!/bin/sh
# Signs release folders with a key made for this CI run, and prints its public
# half for ROOTADMIN_RELEASE_KEYS. The real key is not in CI: a maintainer signs
# the finished release with scripts/sign-release.sh.
#   sign-for-checks.sh KEYFILE FOLDER...
set -eu
KEY=$1
shift
[ -f "$KEY" ] || openssl ecparam -name prime256v1 -genkey -noout -out "$KEY"
for d in "$@"; do
  openssl dgst -sha256 -sign "$KEY" -out "$d/SHA256SUMS.sig" "$d/SHA256SUMS"
done
openssl pkey -in "$KEY" -pubout -outform DER | openssl base64 -A
echo
