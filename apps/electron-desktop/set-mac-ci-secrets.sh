#!/usr/bin/env bash
#
# Set the Mac App Store publishing secrets that .github/workflows/mac-app-store.yml reads.
#
#   MAC_APP_DISTRIBUTION_P12        "Apple Distribution" certificate with its key (.p12 file)
#   MAC_INSTALLER_DISTRIBUTION_P12  "Mac Installer Distribution" certificate with its key (.p12 file)
#   MAC_CERTIFICATES_PASSWORD       the password both .p12 files were exported with
#   MAC_APP_STORE_PROFILE           the Mac App Store provisioning profile (.provisionprofile file)
#   APP_STORE_CONNECT_KEY_ID        App Store Connect API key ID
#   APP_STORE_CONNECT_ISSUER_ID     App Store Connect API issuer ID
#   APP_STORE_CONNECT_API_KEY       the API key itself (.p8 file)
#
# Where each comes from:
#   - Certificates: Xcode > Settings > Accounts > Manage Certificates > + creates them
#     in the login keychain; export each from Keychain Access as .p12 with one password.
#   - Profile: developer.apple.com > Profiles > + > Mac App Store Connect, for
#     ca.dynamicsolutions.persistent and the Apple Distribution certificate.
#   - API key: App Store Connect > Users and Access > Integrations > App Store
#     Connect API, role App Manager. The .p8 downloads once only.
#
# Files are base64-encoded and piped to `gh secret set` over stdin; typed values
# are read with echo off. Nothing reaches argv, the shell history or the disk.
#
# The certificates last a year, so their expiry date is recorded as the
# MAC_CERTIFICATES_EXPIRES repository variable, which credential-expiry.yml checks
# weekly. Run this again after renewing them.
#
# Usage:
#   ./set-mac-ci-secrets.sh
#   ./set-mac-ci-secrets.sh --only MAC_APP_STORE_PROFILE   # replace just one
#
set -euo pipefail

REPO=Dynamic-Solutions-Canada/persistent
FILES=(MAC_APP_DISTRIBUTION_P12 MAC_INSTALLER_DISTRIBUTION_P12 MAC_APP_STORE_PROFILE APP_STORE_CONNECT_API_KEY)
TYPED=(MAC_CERTIFICATES_PASSWORD APP_STORE_CONNECT_KEY_ID APP_STORE_CONNECT_ISSUER_ID)
ONLY=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --only) ONLY+=("${2:?--only needs a secret name}"); shift 2 ;;
    -h|--help) sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

for want in ${ONLY+"${ONLY[@]}"}; do
  [[ " ${FILES[*]} ${TYPED[*]} " == *" $want "* ]] || { echo "Unknown secret: $want" >&2; exit 1; }
done
wanted() { [[ ${#ONLY[@]} -eq 0 || " ${ONLY[*]} " == *" $1 "* ]]; }

command -v gh >/dev/null || { echo "GitHub CLI (gh) not found." >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh is not authenticated. Run 'gh auth login' first." >&2; exit 1; }

for name in "${FILES[@]}"; do
  wanted "$name" || continue
  read -r -p "$name file path: " path
  path="${path/#\~/$HOME}"
  [[ -f "$path" ]] || { echo "No such file: $path" >&2; exit 1; }
  if [[ "$name" == APP_STORE_CONNECT_API_KEY ]]; then
    gh secret set "$name" --repo "$REPO" < "$path"
  else
    base64 < "$path" | tr -d '\n' | gh secret set "$name" --repo "$REPO"
  fi
  echo "  set $name"
done

for name in "${TYPED[@]}"; do
  wanted "$name" || continue
  read -r -s -p "$name: " value
  echo
  printf '%s' "$value" | gh secret set "$name" --repo "$REPO"
  unset value
  echo "  set $name"
done

if wanted MAC_APP_DISTRIBUTION_P12 || wanted MAC_INSTALLER_DISTRIBUTION_P12; then
  read -r -p "Earliest certificate expiry (YYYY-MM-DD, shown in Keychain Access): " expires
  [[ "$expires" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "Expected YYYY-MM-DD." >&2; exit 1; }
  gh variable set MAC_CERTIFICATES_EXPIRES --repo "$REPO" --body "$expires"
  echo "  set variable MAC_CERTIFICATES_EXPIRES=$expires"
fi
