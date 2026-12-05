# Security Policy & Architecture

## Security Architecture

OrgCockpit runs completely inside your Salesforce org using standard Lightning Web Components (`orgCockpitConsole`) and a lightweight Visualforce REST/Tooling API bridge (`OrgCockpitBridge`). No external servers, browser extensions, or third-party data relays are involved.

### 1. Session Token Isolation

- The Visualforce bridge (`OrgCockpitBridge.page`) obtains the current user's API-capable session (`{!$Api.Session_ID}`) inside the isolated Visualforce origin (`.vf.force.com` / `.visualforce.com`).
- **The session token never leaves the Visualforce iframe.** It is never transmitted over `window.postMessage` to the Lightning Web Component or stored in `localStorage` / `sessionStorage`.
- The LWC sends relative REST/Tooling requests (`POST /services/data/...` or `/sobjects/...`, `/query/...`, `/tooling/...`, `/jobs/ingest/...`) to the Visualforce page, which executes same-origin `fetch()` calls directly against Salesforce and returns only the parsed JSON/text response payload.

### 2. Strict Origin Allowlisting

`OrgCockpitBridge.page` validates `event.origin` on every incoming `postMessage` and accepts requests **only** from trusted Salesforce Lightning, My Domain, Setup, and Visualforce domains:

- `.lightning.force.com` / `.lightning.force.mil` / `.lightning.crmforce.mil`
- `.my.salesforce.com` / `.my.salesforce.mil`
- `.vf.force.com` / `.vf.force.mil`
- `.visualforce.com`
- `.salesforce-setup.com` / `.salesforce-setup.mil`
- `.sfcrmapps.cn`

Requests from any non-Salesforce origin or without the expected message envelope are silently ignored.

### 3. Same-Org Relative API Path Enforcement

- Every path passed to `handleRestRequest()` is normalized to a relative `/services/data/<discoveredApiVersion>/...` path on the current org's Visualforce host.
- Arbitrary external hosts or cross-origin URLs cannot be invoked through the bridge.
- Incoming custom request headers strip any attempt to override the `Authorization` header.

### 4. Access Control & Permissions

- **Custom Permission Gate:** The `orgCockpitConsole` LWC checks `@salesforce/customPermission/OrgCockpit_Access` at initialization. Users without this permission see an "Access Restricted" screen and the Visualforce bridge iframe is never mounted.
- **Apex Controller Security (`with sharing` + `USER_MODE`):** `OrgCockpitSimulatorController` and `OrgCockpitFormulaController` run `with sharing`, verify `FeatureManagement.checkPermission('OrgCockpit_Access')` on every invocation, validate object/field accessibility via Schema Describe, and execute formula SOQL queries with `AccessLevel.USER_MODE`.
- **Savepoint Dry-Run & Non-Transactional Side Effects:** `OrgCockpitSimulatorController.simulateDml` brackets all simulated DML between `Database.setSavepoint()` and `Database.rollback(sp)` inside a `finally` block so zero database record mutations persist. Temporary `TraceFlag` records created for log attribution are deleted in `finally` without touching pre-existing user trace flags. Because Salesforce cannot roll back non-transactional side effects (`Publish Immediately` Platform Events, external HTTP callouts, and Auto-Number increments), OrgCockpit displays explicit warnings in the simulation drawer and requires confirmation before running dry-runs in Production orgs.
- **Permission Set Assignment:** Access to the `OrgCockpit` Lightning App, `OrgCockpit` Tab, `OrgCockpit_Access` Custom Permission, `OrgCockpitBridge` Visualforce Page, and Apex controllers is bundled in the `OrgCockpit` Permission Set.
- **Native Salesforce CRUD / FLS / Sharing:** Every REST, UI API, Tooling API, Apex, and Bulk API 2.0 request runs strictly as the logged-in user and obeys all org profiles, permission sets, field-level security, sharing rules, and validation rules.

### 5. Production vs. Sandbox Guardrails & Read-Only Safe Mode

- **Automatic Environment Detection:** `OrgCockpitBridge.page` queries `Organization` (`IsSandbox`, `OrganizationType`, `InstanceName`, `TrialExpirationDate`) so the workspace identifies Production, Sandbox, Scratch Org, and Developer environments.
- **Production Read-Only Safe Mode:** When connected to a Production org, Read-Only Safe Mode activates automatically by default (unless unlocked for the current browser session), blocking inline record editing, SOQL grid edits/deletes, Data Import writes/deletes, and User/Permission mutations while preserving read-only inspection and `TraceFlag` debugging.
- **In-App Confirmation Gates:** Even when Safe Mode is unlocked, Production write operations and all deletions trigger an in-app confirmation modal (requiring typed `DELETE` for Production deletions and `CONFIRM` for bulk Production updates/upserts).
- **Elevated Capability:** Treat the `OrgCockpit` permission set as an elevated administrator/developer capability and assign it in Production only to trusted admins/developers who already have API Enabled and appropriate object permissions.

## Reporting a Vulnerability

If you discover a security issue, please do **not** open a public GitHub issue with exploit details.

Instead, please report it privately via GitHub Security Advisories (**Security -> Advisories -> Report a vulnerability**) on this repository or contact the maintainer directly. Include:

- Steps to reproduce or proof-of-concept
- Affected file(s) and Salesforce org environment (e.g., Commercial, Sandbox, Gov Cloud)
- Potential security impact
