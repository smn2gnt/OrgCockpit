# OrgCockpit

[![CI](https://github.com/smn2gnt/OrgCockpit/actions/workflows/ci.yml/badge.svg)](https://github.com/smn2gnt/OrgCockpit/actions/workflows/ci.yml)
[![Website](https://img.shields.io/badge/Website-orgcockpit.com-0176d3.svg)](https://orgcockpit.com)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)

**OrgCockpit — Native Salesforce Developer Tools built with Lightning Web Components (LWC) and a lightweight Visualforce REST/Tooling API bridge.**

Inspect all fields on any record, run SOQL/SOSL queries with context-aware autocomplete and inline grid editing, import data via REST Collections or Bulk API 2.0, explore object metadata, analyze Apex debug logs with a replay debugger, stream Platform Events & CDC, monitor org limits & async jobs, manage user permissions and `LoginAs`, and search across records and commands with Dark & Light themes — directly inside any Salesforce org without browser extensions or external servers.

![OrgCockpit workspace in Dark Mode showing the SOQL / SOSL query editor with context-aware autocomplete and results grid](docs/images/orgcockpit-soql.jpg)

### Walkthrough Video (1:47 HD)

[![Watch Walkthrough Video (1:47 HD)](https://img.shields.io/badge/▶_Watch_Walkthrough_Video-1:47_HD-2563eb?style=for-the-badge)](https://orgcockpit.com/#walkthrough)
[![Try Interactive Preview](https://img.shields.io/badge/Try_Interactive_Preview-orgcockpit.com-0f172a?style=for-the-badge)](https://orgcockpit.com/#preview)

- **Stream in Browser (1080p HD):** [Watch Walkthrough on OrgCockpit.com](https://orgcockpit.com/#walkthrough)
- **Repository MP4 File:** [docs/videos/orgcockpit-walkthrough-hd.mp4](docs/videos/orgcockpit-walkthrough-hd.mp4)

---

## 1-Click Deploy to Salesforce

[![Deploy to Salesforce (Production / Developer)](https://raw.githubusercontent.com/afawcett/githubsfdeploy/master/src/main/webapp/resources/img/deploy.png)](https://githubsfdeploy.herokuapp.com?owner=smn2gnt&repo=OrgCockpit&ref=main)
[![Deploy to Sandbox](https://img.shields.io/badge/Deploy%20to-Salesforce%20Sandbox-orange?style=for-the-badge&logo=salesforce)](https://githubsfdeploy-sandbox.herokuapp.com?owner=smn2gnt&repo=OrgCockpit&ref=main)

---

## Features

### 1. Record All-Fields Inspector & Inline Editor

- View **every accessible field** on any Salesforce record (including fields omitted from page layouts).
- Filter fields by label, API name, value, data type, **Hide Null / Blank**, **Custom Only (`__c`)**, **Formulas Only**, and **Editable Only**.
- Inline edit values directly (checkboxes, picklists, text/numbers/dates) and save via REST `PATCH` / UI API, or run **Simulate (Dry Run)** first to preview every formula, trigger, Flow, and rollup side effect with zero database writes.
- **Quick Record ID Jumper & 15 ↔ 18-char Converter:** Paste any 15- or 18-character ID in the Global Search / Command Palette (`Cmd+K` / `Ctrl+K`) or Record Inspector to convert to a case-safe 18-char ID and jump straight to the record.
- **Dynamic Formula Playground (`Formula.builder()`):** Click **Formula Playground** or the `fx` button next to any formula field to test or modify Salesforce formula expressions live against the current record (including unsaved inline edits).
- Quick Record Finder by Object API Name + Name, clickable reference IDs to traverse related records, and 1-click JSON/CSV export.

### 2. Data Export (SOQL / SOSL)

- **Multi-Tab Query Workspace** with persistent Query History and named Saved Queries (`localStorage`).
- **Context-Aware SOQL Autocomplete:**
  - `SELECT`: accessible fields, parent relationship traversal (`Account.Owner.Name`), and child relationship subqueries.
  - `FROM`: SObjects and child relationships inside subqueries.
  - `WHERE`: type-aware operators, live picklist values, RecordType DeveloperName/Name/Id, boolean values, SOQL date literals (`TODAY`, `LAST_N_DAYS:30`, etc.), current User ID, `IN (...)` list continuation, and `LIKE` patterns.
  - `ORDER BY`, `GROUP BY`, `LIMIT`, and `OFFSET` suggestions.
- **`FIELDS(ALL) -> Expand`** macro, **`Select All Custom (__c)`**, and SOQL formatter.
- **Query Plan Optimizer** (`?explain=`) showing selectivity, leading operation type, cardinality, and relative cost.
- Execute against **Standard REST API**, **Deleted/Archived (`/queryAll`)**, **Tooling API (`/tooling/query`)**, or **SOSL (`/search`)**, with batch pagination (`Load Next Batch`, `Fetch All Remaining`, `Auto-Fetch All Pages`).
- **Results Grid:** Global search, per-column filters, column sorting, **Inline Grid Editing**, clickable child subquery drawer, row delete, and export to **Excel (TSV)**, **CSV**, **JSON**, or **Send to Data Import**.

### 3. Data Import (Insert / Update / Upsert / Delete)

- Supports **REST Collections** (configurable batch size 1–200, concurrency 1–6 threads, `All-or-None` rollback) and **Bulk API 2.0** (`/jobs/ingest` async CSV upload & polling).
- Accepts **Excel / TSV**, **CSV**, **CSV (`;`)**, and **JSON** via paste or file upload, with auto-format detection and downloadable object templates.
- **Smart Auto-Mapping & Relationship External IDs:** Automatically maps headers to target fields, skips read-only/formula fields, and supports `RelationshipName.ExternalIdField__c` lookups.
- **Bulk Value Overrides & Constant/Null Fields:** Set per-field value modes across all rows (**`From Data`**, **`Fixed Value`**, **`Set to Null`** sending `null` in REST / `#N/A` in Bulk API 2.0, or **`Default if Blank`**) with metadata-aware picklist and boolean controls; use **`Add Fixed / Null Field`** to set or clear fields not included in your SOQL query/file, and **`Skip Non-Key Fields`** to quickly skip everything except `Id` / External ID on records sent from **Data Export**.
- **Pre-Flight Validation, Preview & Recovery:** Live **Data Preview** (including resolved fixed values and `#N/A` nulls), row-level data type coercion/validation before execution, live progress bar, stop/abort support, **Retry Failed Rows** (preserving value overrides and constant fields), and exportable Results / Failed CSVs.

### 4. Object & Field Metadata Explorer

- Browse all SObjects in the org (filter by name, label, key prefix, or Custom Only).
- Inspect **Fields** (types, lengths, attributes, formulas, picklist values, references, help text), **Child Relationships**, and **Record Types**.
- 1-click **Open in Data Export (SOQL)**, **Open in Data Import**, and **Export Data Dictionary (CSV)**.

### 5. Debug Logs, Log Visualiser & Replay Debugger

- Browse recent `ApexLog` entries via Tooling API, filter logs by user/operation/status, collapse the log sidebar for full-width analysis, or **Upload `.log`** / **Paste Log** locally without hitting org APIs.
- **1-Click `Enable 30-Min Debug Trace on My User`** creates or extends a `USER_DEBUG` `TraceFlag` automatically.
- **Interactive Execution Timeline / Flamegraph:** Zoomable depth-track waterfall color-coded by Apex, SOQL, DML, Callout, Flow, Validation/Workflow, and Errors, with category filters, search highlight, and clickable error/`USER_DEBUG` pins.
- **Expandable Call Tree:** Hierarchical execution tree with Total Time vs. Self Time bars, SOQL/DML/row rollups, hotspot badges, and 1-click **Expand Slowest Path**.
- **Log-Only Replay Debugger:** Step-through playback (`Play`/`Pause`, `0.5x–10x` speed, `Step Forward`, `Step Back`, `Step Over`, `Step Out`, interactive scrubber, keyboard shortcuts) with live **Call Stack**, scoped **Variables & Changed-Value Diffs**, **Running Governor Limits**, live **Debug Console**, and step/conditional **Breakpoints**.
- **Governor Limits & Performance Analysis:** Multi-namespace visual limit gauges, SOQL hotspot & duplicate detection (with 1-click **Open in SOQL Tab**), DML, Callout, Top Methods, and Exceptions/Validation tables.
- **Enhanced Raw Log:** Filter by `Full Log`, `USER_DEBUG Only`, `Exceptions & Errors`, `SOQL Queries`, `DML`, `Flow & Validation`, or `Governor Limits`, search lines, jump to highlighted lines from any view, and download `.log` files.

### 6. User Quick Search & Actions

- **Dual Entry Points:** Access via the dedicated **Users** tab or the **Quick Users** header popover from any workspace tab with synchronized search & selection state.
- **Instant Multi-Field Search:** Search users by Name, Username, Alias, Email, Profile, Role, or paste a `005` User ID, with **Active / Inactive / All** and **User Type** filters.
- **Inspector-Style User Card:** Displays clickable Setup links for **Name**, **Profile**, and **Role**, **18-char ID** (jump to Record All-Fields Inspector or 1-click copy), **Username** copy, **Language | Locale** flags, and live status pills (**Active/Inactive**, **Frozen**, **Debug Mode**, **Logs Active**).
- **Inline Permission Set (`PSet`) & Permission Set Group (`PSetG`) Manager:** View active assignments, filter and assign available Permission Sets or Permission Set Groups, remove assignments, or jump directly to Setup.
- **1-Click Admin & Debug Actions:**
  - **`Details`:** Open the User Setup detail page in a new tab.
  - **`Reset`:** Two-step confirmation to trigger a Salesforce password reset email via REST (`DELETE /sobjects/User/<id>/password`).
  - **`Enable Logs` / `Extend` / `Disable`:** Create, extend (30m–24h with selectable `DebugLevel`), or delete `USER_DEBUG` `TraceFlag` records for any user.
  - **`Enable / Disable Debug Mode`:** Toggle Lightning Component Debug Mode (`UserPreferencesUserDebugModePref`).
  - **`LoginAs`:** Impersonate eligible internal or Experience Cloud portal users via `/servlet/servlet.su` on your org's My Domain.
  - **`Freeze / Unfreeze`**, **`User Logs`** (jump to the **Debug Logs** tab filtered to that user), and **`Inspect`** (jump to the **Record Inspector** tab).

### 7. Global Search, Command Palette, Workspace Modes & Production Guardrails

- **Global Search & Command Palette (`Cmd+K` / `Ctrl+K` or Header Search Bar):** Keyboard-driven launcher from any tab to search live org records (`find <term>` / `rec <term>`), inspect a pasted 15/18-char Record ID, open any SObject in Metadata Explorer (`meta <object>`), run saved or recent SOQL queries (`soql <term>`), jump to Data Import (`import <object>`), stream or publish Platform Events & CDC (`event <term>`, `cdc <term>`, `publish <event>`), search users & `LoginAs` (`login <user>`), toggle Safe Mode, or enable your own 30-min `TraceFlag`.
- **Dark & Light Themes:** Switch between Dark and Light modes from the header toggle, persisted across sessions.
- **Flexible Window Modes & State Handoff:** Expand or restore the Utility Bar panel inline, or **Pop Out** to a **Separate Window**, **New Browser Tab**, or **Full Screen Tab** while carrying over active workspace state (including **Follow Active Record** sync in detached windows).
- **Environment Detection & Production Guardrails:** Automatically identifies **Production**, **Sandbox**, **Scratch Org**, and **Developer Edition** environments via `Organization` metadata and tints the header crimson/amber in Production with a persistent guardrail banner.
- **Read-Only Safe Mode & Confirmation Gates:** Auto-enables Read-Only Safe Mode in Production orgs (locking inline edits, grid saves, Data Import writes/deletes, event publishing, and User/Permission mutations) with an explicit header/banner unlock toggle and in-app confirmation modal (requiring typed `DELETE` for Production deletions and `CONFIRM` for bulk Production updates/upserts).

### 8. Platform Event & CDC Live Streamer + Test Publisher

- **Native `lightning/empApi` & CometD Visualforce Fallback Streaming:** Subscribe simultaneously to **Platform Events** (`/event/MyEvent__e`), **Change Data Capture** (`/data/ChangeEvents`, `/data/AccountChangeEvent`, `/data/Custom__ChangeEvent`), **PushTopics** (`/topic/MyTopic`), or custom CometD channels with configurable Replay ID (`-1` New Only, `-2` All Retained, or custom Replay ID). Automatically falls back to a CometD Visualforce bridge transport when `empApi` is unavailable (e.g., in standalone or detached pop-out windows). Subscriptions remain active in the background across workspace tabs with a live count indicator on the **Events & CDC** tab.
- **Live Payload Filtering, Pause/Buffering & Clear:** Filter incoming streams in real time by channel chips, change-type chips (`CREATE`, `UPDATE`, `DELETE`, `UNDELETE`, `PUBLISHED`, `GAP`), plain text, Regular Expressions (`.*`), or structured dot-path expressions (`Status__c=Shipped`, `Amount__c>100`, `ChangeEventHeader.changeType=UPDATE`). Pause freezes the visible feed while buffering incoming events with a queued counter before flushing on Resume, or export filtered streams to JSON.
- **Structured JSON Diff Workbench:** Compare any two captured events (**Set A** / **Set B** or 1-click **Diff vs. Previous**) with canonical key-sorted **Field Table** and line-by-line **Unified JSON Diff** views across either `Payload` or `Full CometD Envelope`, plus clickable CDC `recordIds` that jump straight into the Record All-Fields Inspector.
- **Describe-Driven Test Event Publisher (`POST /sobjects/MyEvent__e`):** Auto-generates typed inputs (checkboxes, picklists, date/datetime pickers with `Now` helpers, numbers, textareas) from the Platform Event's REST Describe metadata with two-way **Auto Form ↔ Raw JSON** editing, **Fill Sample Values**, **Replay in Publisher** from captured events, recent publish history, and full Safe Mode / Production confirmation enforcement.

### 9. Org Limits & Async Jobs Monitor ("Org Health" Tab)

- **Org Limits Dashboard (`GET /limits/`):** Visualizes core limits (`DailyApiRequests`, `DailyBulkV2QueryJobs`, `DataStorageMB`, `FileStorageMB`, `SingleEmail`, `HourlyTimeBasedWorkflow`) alongside all org limits with configurable Warning/Critical thresholds, threshold alert banners, nested sub-limit breakdowns, category/search filters, auto-refresh polling (`5s–60s`), and CSV/JSON export.
- **Async Apex Queue Monitor (`AsyncApexJob`):** Inspects Batch Apex, Queueable, Future, and Scheduled Apex jobs with progress bars, Flex Queue (`Holding / 100`) counter, duration calculation, `ExtendedStatus` error trace viewer, 1-click SOQL history query, and `System.abortJob` cancellation via Tooling API `executeAnonymous` (gated by Safe Mode and typed `ABORT` confirmation in Production).
- **Scheduled Jobs (`CronTrigger` / `CronJobDetail`):** Lists scheduled jobs with decoded job types (`Scheduled Apex`, `Scheduled Flow`, `Batch Job`, etc.), cron expressions, next/previous fire times, execution counts, and abort controls.

### 10. True Transaction Dry-Run / "What-If" Simulator (`Savepoint` + `Database.rollback` + Live Log Attribution)

- Available before saving inline edits in **Record Inspector** or **SOQL Grid**, and before executing batches in **Data Import** (**Simulate (Dry Run)**).
- Executes real DML (`Database.insert` / `update` / `upsert` / `delete` with `allOrNone`) inside an Apex `Savepoint`, re-queries mutated records (and Master-Detail parent rollup fields) inside the same transaction, captures exact governor limits consumed (`SOQL Queries`, `Query Rows`, `DML Statements`, `DML Rows`, `CPU Time`, `Heap Size`, plus async/callout/event telemetry), and rolls back unconditionally in a `finally` block.
- **Automatic Debug Log Capture & Attribution:** Optionally creates a short-lived `USER_DEBUG` `TraceFlag` (deleted automatically after completion if created by OrgCockpit), correlates the exact `ApexLog` via transaction markers, attributes field changes to specific Flows, Apex Triggers, or Workflow Field Updates, surfaces cascading DML on other objects, and opens the full log in **Debug Logs & Replay Debugger** in 1 click.
- Displays an explicit warning for non-transactional side effects (`Publish Immediately` Platform Events, callouts, and Auto-Number increments) that Salesforce cannot roll back.

### 11. Dynamic Formula Playground (`Formula.builder()`)

- Embedded in **Record Inspector**, **Object & Field Metadata Explorer** (dedicated sub-tab + **Test in Playground** on formula fields), and **SOQL Workspace** (batch evaluation across returned query rows).
- Evaluates any Salesforce formula expression live using Apex `Formula.builder()` (`FormulaEval`) without deploying metadata — displaying the resolved **Return Type** (`Auto-Detect` or explicit `FormulaReturnType`), **Referenced Fields** (`getReferencedFields()`), live single-record values (with optional unsaved draft overrides), or batch results across SOQL queries and result sets with CSV/JSON export.

---

## Why OrgCockpit?

- **Works in any API-enabled org:** Automatically discovers the highest REST API version supported by your org (`/services/data/`).
- **Zero external infrastructure:** No browser extensions to install, no OAuth tokens stored externally, and no data leaves Salesforce.
- **User security context:** All operations execute strictly as the logged-in user and honor Salesforce CRUD, FLS, sharing rules, and validation rules.

---

## Installation

### Option 1: 1-Click Deploy

Click one of the **Deploy to Salesforce** buttons at the top of this README and authorize your target org.

### Option 2: Salesforce CLI Deploy

```bash
git clone https://github.com/smn2gnt/OrgCockpit.git
cd OrgCockpit

# Deploy metadata and assign the OrgCockpit permission set
./scripts/deploy-org.sh my-org-alias
```

Or run the Salesforce CLI commands directly:

```bash
sf project deploy start --source-dir force-app --target-org my-org-alias
sf org assign permset --name OrgCockpit --target-org my-org-alias
```

### Option 3: Unlocked Package (2GP)

To build a no-namespace 2GP Unlocked Package in your own Dev Hub:

```bash
./scripts/create-unlocked-package.sh my-devhub-alias
```

---

## Post-Install Setup

1. **Assign Permission Set:**
   Assign the **`OrgCockpit`** (`OrgCockpit`) permission set to authorized administrators/developers in **Setup -> Permission Sets** (or via `./scripts/deploy-org.sh`).
2. **Open the Workspace:**
   Open the **App Launcher** in Lightning Experience and select **OrgCockpit** (`OrgCockpit`), or navigate directly to the **OrgCockpit** tab.
3. **Optional — Add to Any Existing Lightning App's Utility Bar:**
   1. Go to **Setup -> App Manager** and edit your target Lightning App (e.g., Sales, Service Console).
   2. Go to **Utility Items (Desktop Only) -> Add Utility Item** and choose **`OrgCockpit Console`** (`orgCockpitConsole`).
   3. Recommended settings:
      - **Label:** `OrgCockpit`
      - **Icon:** `setup_assistant_guide`
      - **Panel Width:** `1150`
      - **Panel Height:** `680`
   4. Save — the console automatically detects the active `recordId` whenever you're viewing a Record Page and provides an **Expand / Restore** toggle plus a **Pop Out** menu (**Separate Window**, **New Browser Tab**, or **Full Screen Tab**) with live workspace state handoff.

---

## Architecture & Security

`orgCockpitConsole` (LWC orchestrator shell) coordinates modular workspace components (`sfRecordInspector`, `sfSoqlWorkspace`, `sfDataImport`, `sfMetadataExplorer`, `sfLogVisualiser`, `sfUserQuickActions`, `sfEventStreamer`, `sfOrgHealth`, `sfCommandPalette`) over a shared `orgCockpitService` layer, embedding `OrgCockpitBridge.page` inside a hidden same-org iframe via `window.postMessage`:

- The bridge enforces a strict Salesforce origin allowlist (Commercial, Sandbox, Government Cloud, and Hyperforce China domains).
- `{!$Api.Session_ID}` stays strictly inside the Visualforce iframe and is never sent to the LWC.
- Access to the console is gated by the `OrgCockpit_Access` Custom Permission.

See [SECURITY.md](SECURITY.md) for full details and vulnerability reporting guidelines.

---

## Development & Testing

```bash
npm install
npm test                  # Run Jest unit tests
npm run test:unit:coverage
npm run lint              # Run ESLint on LWC source
npm run prettier:verify   # Verify code formatting
```

To spin up a fresh scratch org and open the tool:

```bash
./scripts/setup-scratch-org.sh orgcockpit-scratch
```

---

## Contributing

Contributions, bug reports, and feature requests are welcome!

- Read [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, coding guidelines, and pull request requirements.
- Open a [GitHub Issue](https://github.com/smn2gnt/OrgCockpit/issues) to report bugs or propose enhancements.

---

## License

This project is licensed under the [MIT License](LICENSE).
