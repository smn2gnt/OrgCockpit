#!/usr/bin/env bash
set -euo pipefail

# Deploy OrgCockpit to an existing Salesforce org and assign the permission set.
# Usage: ./scripts/deploy-org.sh [target-org-alias]

TARGET_ORG="${1:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${ROOT_DIR}"

if [[ -n "${TARGET_ORG}" ]]; then
    echo "Deploying OrgCockpit to org '${TARGET_ORG}'..."
    sf project deploy start --source-dir force-app --target-org "${TARGET_ORG}"
    echo "Assigning OrgCockpit permission set..."
    sf org assign permset --name OrgCockpit --target-org "${TARGET_ORG}"
else
    echo "Deploying OrgCockpit to default target org..."
    sf project deploy start --source-dir force-app
    echo "Assigning OrgCockpit permission set..."
    sf org assign permset --name OrgCockpit
fi

echo ""
echo "Deployment complete!"
echo "Next steps:"
echo "  1. Open Lightning Experience -> App Launcher -> OrgCockpit"
echo "  2. Optionally add 'OrgCockpit Console' to any App's Utility Bar in Setup -> App Manager"
