#!/bin/bash
# Use one temporary keychain for the agent executables, CLI, application and disk image.
set -euo pipefail

for name in APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY \
  APPLE_API_ISSUER CATCH_APPLE_API_KEY_P8_BASE64 TAURI_SIGNING_PRIVATE_KEY; do
  if [[ -z "${!name:-}" ]]; then
    echo "::error::Missing $name in the release environment"
    exit 1
  fi
done
if [[ -n "${APPLE_SIGNING_IDENTITY:-}" && "$APPLE_SIGNING_IDENTITY" != "Developer ID Application: "* ]]; then
  echo "::error::APPLE_SIGNING_IDENTITY must be a Developer ID Application identity"
  exit 1
fi

umask 077
temporary="$(mktemp -d "$RUNNER_TEMP/catch-signing.XXXXXX")"
keychain="$temporary/signing.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$temporary"
}
trap cleanup EXIT
password="$(openssl rand -hex 24)"
printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$temporary/certificate.p12"
export APPLE_API_KEY_PATH="$temporary/AuthKey.p8"
printf '%s' "$CATCH_APPLE_API_KEY_P8_BASE64" | base64 --decode > "$APPLE_API_KEY_PATH"

security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 7200 "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$temporary/certificate.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
if [[ -z "${APPLE_SIGNING_IDENTITY:-}" ]]; then
  # Limit identity selection to the imported certificate, never the runner's other keychains.
  APPLE_SIGNING_IDENTITY="$(security find-identity -v -p codesigning "$keychain" |
    sed -nE 's/^[[:space:]]*[0-9]+\)[[:space:]]+[[:xdigit:]]+[[:space:]]+"(Developer ID Application: [^"]+)"[[:space:]]*$/\1/p')"
  if [[ -z "$APPLE_SIGNING_IDENTITY" || "$APPLE_SIGNING_IDENTITY" == *$'\n'* ]]; then
    echo "::error::The release certificate must contain exactly one valid Developer ID Application identity, or set CATCH_APPLE_SIGNING_IDENTITY explicitly"
    exit 1
  fi
  export APPLE_SIGNING_IDENTITY
fi
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD CATCH_APPLE_API_KEY_P8_BASE64

# Bundled resources are outside the list of executables Tauri signs on its own.
agents=apps/desktop/src-tauri/resources/agents
bash scripts/sign-macos-agents.sh "$agents" "$APPLE_SIGNING_IDENTITY"
# The public CLI (gated for stable) and the private collector (every macOS channel).
CATCH_CARGO_TARGET="$CATCH_MACOS_TARGET" node scripts/bundle-cli.ts
for command in apps/desktop/src-tauri/resources/bin/catch* apps/desktop/src-tauri/resources/background/catch-background-sync; do
  [[ -f "$command" ]] || continue
  codesign --force --sign "$APPLE_SIGNING_IDENTITY" --options runtime --timestamp "$command"
done

node scripts/release.mjs configure "$temporary/release.json"
# A retry may reuse compilation but must never reuse a previous bundle output.
bundle="target/$CATCH_MACOS_TARGET/release/bundle"
rm -rf "$bundle/macos" "$bundle/dmg"
VITE_CATCH_UPDATES=1 pnpm tauri build --ci --config "$temporary/release.json" \
  --target "$CATCH_MACOS_TARGET" --bundles app,dmg -- --locked

name="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).productName' "$temporary/release.json")"
app="$bundle/macos/$name.app"
channel_identifier="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).identifier' "$temporary/release.json")"
set -- "$bundle"/dmg/*.dmg
[[ $# == 1 && -f "$1" ]]
dmg="$1"
codesign --verify --deep --strict --verbose=2 "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=2 "$app"
"$app/Contents/Resources/agents/codex-node" --version
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")" == "$CATCH_RELEASE_VERSION" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Contents/Info.plist")" == "$channel_identifier" ]]
codesign --verify --strict "$dmg"
xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
  --issuer "$APPLE_API_ISSUER" --wait --output-format json > "$temporary/notarization.json"
jq -e '.status == "Accepted"' "$temporary/notarization.json"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"

output="${CATCH_RELEASE_OUTPUT:-$RUNNER_TEMP/catch-macos}"
mkdir -p "$output"
cp "$dmg" "$output/Catch.dmg"
cp "$bundle/macos/$name.app.tar.gz" "$output/Catch.app.tar.gz"
cp "$bundle/macos/$name.app.tar.gz.sig" "$output/Catch.app.tar.gz.sig"
cp "$temporary/release.json" "$output/release-config.json"
