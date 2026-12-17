# Contributing to OrgCockpit

Thank you for helping improve OrgCockpit! This project aims to keep a clean, portable codebase that deploys to any API-enabled Salesforce org.

## Core Design Principles

1. **Org-Agnostic:** Never reference org-specific custom objects, custom fields, managed package namespaces, or hardcoded Salesforce instance URLs.
2. **User Security Context:** All API calls must execute through the logged-in user's permissions and never expose session IDs outside the Visualforce bridge page.

## Prerequisites

- [Node.js](https://nodejs.org/) v20+ (tested on Node 20, 22, and 24)
- [Salesforce CLI (`sf`)](https://developer.salesforce.com/tools/salesforcecli)
- A Salesforce Dev Hub (optional, for scratch org testing)

## Local Development Setup

```bash
git clone https://github.com/smn2gnt/OrgCockpit.git
cd OrgCockpit
npm install
```

### Running Checks Locally

```bash
# Run Prettier formatting check
npm run prettier:verify

# Auto-format files if needed
npm run prettier

# Run ESLint on LWC modules
npm run lint

# Run Jest unit tests
npm test

# Run Jest tests with coverage report
npm run test:unit:coverage
```

### Testing in a Scratch Org

If you have a Dev Hub configured in Salesforce CLI:

```bash
./scripts/setup-scratch-org.sh my-scratch-org
```

Or deploy to an existing sandbox / developer org:

```bash
./scripts/deploy-org.sh my-org-alias
```

## Pull Request Guidelines

1. Fork the repository and create a branch from `main`.
2. Add or update Jest unit tests under `force-app/main/default/lwc/orgCockpitConsole/__tests__/` for any new parser, autocomplete, grid, or import engine behavior.
3. Ensure `npm run prettier:verify`, `npm run lint`, and `npm test` all pass locally.
4. Keep PRs focused and fill out the Pull Request template clearly.

## Licensing of Contributions

By submitting a pull request or other contribution to OrgCockpit, you agree that:

1. Your contribution is your original work and you have the legal right to submit it (including any required permission from your employer).
2. You grant the project maintainer a perpetual, worldwide, non-exclusive, royalty-free, irrevocable copyright and patent license to use, modify, redistribute, and re-license your contribution under the MIT License or under any commercial or proprietary license (such as a Salesforce AppExchange Managed Package).
