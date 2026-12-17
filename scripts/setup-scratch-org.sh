#!/usr/bin/env bash
set -euo pipefail

# Create a scratch org, deploy OrgCockpit, assign permission set, and open the app.
# Usage: ./scripts/setup-scratch-org.sh [scratch-org-alias] [duration-days]

ALIAS="${1:-orgcockpit-scratch}"
DAYS="${2:-7}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${ROOT_DIR}"

echo "Creating scratch org '${ALIAS}' (${DAYS} days)..."
sf org create scratch \
    --definition-file config/project-scratch-def.json \
    --alias "${ALIAS}" \
    --set-default \
    --duration-days "${DAYS}"

echo "Deploying force-app metadata..."
sf project deploy start --source-dir force-app --target-org "${ALIAS}"

echo "Assigning OrgCockpit permission set..."
sf org assign permset --name OrgCockpit --target-org "${ALIAS}"

echo "Opening OrgCockpit workspace..."
sf org open --target-org "${ALIAS}" --path lightning/n/OrgCockpit
