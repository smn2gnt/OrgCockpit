#!/usr/bin/env bash
set -euo pipefail

# Create (if needed) and build a version of the 2GP Unlocked Package (no namespace).
# Usage: ./scripts/create-unlocked-package.sh <devhub-org-alias> [wait-minutes]

DEVHUB_ALIAS="${1:-}"
WAIT_MINUTES="${2:-15}"
PACKAGE_NAME="OrgCockpit"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ -z "${DEVHUB_ALIAS}" ]]; then
    echo "Usage: $0 <devhub-org-alias> [wait-minutes]" >&2
    exit 1
fi

cd "${ROOT_DIR}"

HAS_PACKAGE_ALIAS="$(node -e '
const fs = require("fs");
const proj = JSON.parse(fs.readFileSync("sfdx-project.json", "utf8"));
const aliases = proj.packageAliases || {};
console.log(Object.prototype.hasOwnProperty.call(aliases, process.argv[1]) && aliases[process.argv[1]] ? "yes" : "no");
' "${PACKAGE_NAME}")"

if [[ "${HAS_PACKAGE_ALIAS}" != "yes" ]]; then
    echo "Creating 2GP Unlocked Package '${PACKAGE_NAME}' on Dev Hub '${DEVHUB_ALIAS}'..."
    sf package create \
        --name "${PACKAGE_NAME}" \
        --description "OrgCockpit — Native Salesforce Developer Tools inside Lightning Experience" \
        --package-type Unlocked \
        --path force-app \
        --no-namespace \
        --target-dev-hub "${DEVHUB_ALIAS}"
fi

echo "Building new package version for '${PACKAGE_NAME}'..."
sf package version create \
    --package "${PACKAGE_NAME}" \
    --installation-key-bypass \
    --wait "${WAIT_MINUTES}" \
    --code-coverage \
    --target-dev-hub "${DEVHUB_ALIAS}"
