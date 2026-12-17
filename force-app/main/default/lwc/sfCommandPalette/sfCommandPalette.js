import { LightningElement, api } from 'lwc';
import { isValidSalesforceId, to18CharId } from 'c/orgCockpitService';

const INTENT_PREFIX_RE =
    /^(loginas|login|user|meta|describe|obj|soql|query|import|event|stream|cdc|publish|rec|record|find)\s+(.*)$/i;

const CATEGORY_TABS = [
    { key: 'all', label: 'All' },
    { key: 'records', label: 'Records' },
    { key: 'objects', label: 'Objects' },
    { key: 'queries', label: 'Queries' },
    { key: 'users', label: 'Users' },
    { key: 'actions', label: 'Actions' }
];

const DEFAULT_TOOL_NAV_ACTIONS = [
    {
        id: 'act_tab_record',
        type: 'switch-tab',
        tab: 'record',
        title: 'Go to Record Inspector',
        subtitle: 'Inspect & inline-edit all accessible fields on any record',
        badge: 'Data',
        keywords: 'record inspector fields edit'
    },
    {
        id: 'act_tab_soql',
        type: 'switch-tab',
        tab: 'soql',
        title: 'Go to SOQL / SOSL Data Export',
        subtitle: 'Run SOQL/SOSL queries, Query Plan, and export results',
        badge: 'Data',
        keywords: 'soql sosl query export'
    },
    {
        id: 'act_tab_import',
        type: 'switch-tab',
        tab: 'import',
        title: 'Go to Data Import',
        subtitle: 'Insert, Update, Upsert, or Delete via REST or Bulk API 2.0',
        badge: 'Data',
        keywords: 'import insert update upsert delete bulk csv'
    },
    {
        id: 'act_tab_metadata',
        type: 'switch-tab',
        tab: 'metadata',
        title: 'Go to Metadata Explorer',
        subtitle: 'Browse SObjects, formulas, picklists, child relationships, and record types',
        badge: 'Schema',
        keywords: 'metadata explorer describe object schema dictionary'
    },
    {
        id: 'act_tab_logs',
        type: 'switch-tab',
        tab: 'logs',
        title: 'Go to Debug Logs & Trace Flags',
        subtitle: 'Inspect ApexLogs, flamegraphs, call trees, and Replay Debugger',
        badge: 'Observability',
        keywords: 'debug logs trace visualiser replay flamegraph'
    },
    {
        id: 'act_tab_events',
        type: 'switch-tab',
        tab: 'events',
        title: 'Go to Events & CDC Streamer',
        subtitle: 'Stream /event/*, /data/* CDC, PushTopics, JSON diff, and publish events',
        badge: 'Observability',
        keywords: 'events cdc platform event pushtopic stream publish empapi diff'
    },
    {
        id: 'act_tab_health',
        type: 'switch-tab',
        tab: 'health',
        title: 'Go to Org Health (Limits & Async Jobs)',
        subtitle: 'Monitor GET /limits/, AsyncApexJob queues, and CronTrigger scheduled jobs',
        badge: 'Observability',
        keywords: 'org health limits api storage async batch queueable future cron scheduled'
    },
    {
        id: 'act_tab_users',
        type: 'switch-tab',
        tab: 'users',
        title: 'Go to Users & Permissions',
        subtitle: 'Search users, LoginAs, PSets, freeze, reset password, and TraceFlags',
        badge: 'Admin',
        keywords: 'users permissions loginas freeze pset'
    }
];

function parseIntent(rawInput) {
    const trimmed = (rawInput || '').trim();
    const match = INTENT_PREFIX_RE.exec(trimmed);
    if (!match) {
        return { intent: '', term: trimmed };
    }
    const prefix = match[1].toLowerCase();
    const term = (match[2] || '').trim();
    if (prefix === 'login' || prefix === 'loginas' || prefix === 'user') {
        return { intent: 'users', term };
    }
    if (prefix === 'meta' || prefix === 'describe' || prefix === 'obj') {
        return { intent: 'meta', term };
    }
    if (prefix === 'soql' || prefix === 'query') {
        return { intent: 'soql', term };
    }
    if (prefix === 'import') {
        return { intent: 'import', term };
    }
    if (prefix === 'event' || prefix === 'stream' || prefix === 'cdc') {
        return { intent: 'events', term };
    }
    if (prefix === 'publish') {
        return { intent: 'publish', term };
    }
    if (prefix === 'rec' || prefix === 'record' || prefix === 'find') {
        return { intent: 'records', term };
    }
    return { intent: '', term: trimmed };
}

function matchesSearch(term, ...fields) {
    if (!term) return true;
    const lower = term.toLowerCase();
    return fields.some((f) => f && String(f).toLowerCase().includes(lower));
}

export default class SfCommandPalette extends LightningElement {
    @api bridgeReady = false;
    @api readOnlyMode = false;
    @api isProduction = false;
    @api isInUtilityBar = false;
    @api isUtilityExpanded = false;
    @api isConsoleNavigation = false;
    @api allObjectsList = [];
    @api getObjectsCatalogFn;
    @api objectsCatalogVersion = 0;
    @api keyPrefixMap = {};
    @api savedQueries = [];
    @api queryHistory = [];
    @api users = [];
    @api isSearchingUsers = false;
    @api recordResults = [];
    @api isSearchingRecords = false;
    @api isDarkMode = false;
    @api workspaceTools = [];

    searchTerm = '';
    activeCategory = 'all';
    highlightedIndex = 0;
    _userSearchTimer = null;
    _recordSearchTimer = null;

    disconnectedCallback() {
        if (this._userSearchTimer) {
            clearTimeout(this._userSearchTimer);
            this._userSearchTimer = null;
        }
        if (this._recordSearchTimer) {
            clearTimeout(this._recordSearchTimer);
            this._recordSearchTimer = null;
        }
    }

    @api
    focusInput() {
        const input = this.template.querySelector('.cmd-search-input');
        if (input) {
            input.focus();
        }
    }

    get categoryTabs() {
        return CATEGORY_TABS.map((cat) => ({
            ...cat,
            chipClass: `cmd-cat-chip ${this.activeCategory === cat.key ? 'active' : ''}`
        }));
    }

    get envNoticeLabel() {
        if (this.isProduction && this.readOnlyMode) {
            return 'PRODUCTION • Safe Mode ON';
        }
        if (this.isProduction) {
            return 'PRODUCTION • Writes Unlocked';
        }
        if (this.readOnlyMode) {
            return 'Safe Mode ON';
        }
        return '';
    }

    get searchingBannerText() {
        if (this.isSearchingRecords && this.isSearchingUsers) {
            return 'Searching org records & users...';
        }
        if (this.isSearchingRecords) {
            return 'Searching org records...';
        }
        if (this.isSearchingUsers) {
            return 'Searching org users...';
        }
        return '';
    }

    _baseCommandsCache = null;

    _getBaseCommands() {
        const searchTerm = this.searchTerm;
        const activeCategory = this.activeCategory;
        const allObjectsList =
            typeof this.getObjectsCatalogFn === 'function' ? this.getObjectsCatalogFn() || [] : this.allObjectsList;
        const objectsCatalogVersion = this.objectsCatalogVersion;
        const keyPrefixMap = this.keyPrefixMap;
        const savedQueries = this.savedQueries;
        const queryHistory = this.queryHistory;
        const users = this.users;
        const recordResults = this.recordResults;
        const readOnlyMode = this.readOnlyMode;
        const isDarkMode = this.isDarkMode;
        const isInUtilityBar = this.isInUtilityBar;
        const isUtilityExpanded = this.isUtilityExpanded;
        const workspaceTools = this.workspaceTools;

        const cache = this._baseCommandsCache;
        if (
            cache &&
            cache.searchTerm === searchTerm &&
            cache.activeCategory === activeCategory &&
            cache.allObjectsList === allObjectsList &&
            cache.objectsCatalogVersion === objectsCatalogVersion &&
            cache.keyPrefixMap === keyPrefixMap &&
            cache.savedQueries === savedQueries &&
            cache.queryHistory === queryHistory &&
            cache.users === users &&
            cache.recordResults === recordResults &&
            cache.readOnlyMode === readOnlyMode &&
            cache.isDarkMode === isDarkMode &&
            cache.isInUtilityBar === isInUtilityBar &&
            cache.isUtilityExpanded === isUtilityExpanded &&
            cache.workspaceTools === workspaceTools
        ) {
            return cache.result;
        }

        const trimmed = (searchTerm || '').trim();
        const { intent, term } = parseIntent(trimmed);
        const lowerTerm = term.toLowerCase();
        const items = [];

        // 1. Direct Record ID commands
        if (isValidSalesforceId(trimmed)) {
            const id18 = to18CharId(trimmed);
            const prefix = id18.slice(0, 3);
            const resolvedObj = (keyPrefixMap && keyPrefixMap[prefix]) || 'Salesforce Record';
            items.push(
                {
                    id: `rec_inspect_${id18}`,
                    type: 'inspect-record',
                    category: 'actions',
                    categoryLabel: 'Record',
                    title: `Inspect Record ${id18}`,
                    subtitle: `Open all fields for ${resolvedObj} in Record Inspector`,
                    badge: resolvedObj,
                    recordId: id18,
                    score: 1000
                },
                {
                    id: `rec_copy_${id18}`,
                    type: 'copy-id',
                    category: 'actions',
                    categoryLabel: 'Utility',
                    title: `Copy 18-Char Case-Safe ID (${id18})`,
                    subtitle: 'Copy normalized 18-character ID to clipboard',
                    badge: 'Copy ID',
                    recordId: id18,
                    score: 950
                },
                {
                    id: `rec_query_${id18}`,
                    type: 'query-record',
                    category: 'queries',
                    categoryLabel: 'SOQL',
                    title: `Query Record ${id18} in SOQL`,
                    subtitle: `Run SELECT Id, CreatedDate, LastModifiedDate FROM ${resolvedObj === 'Salesforce Record' ? 'Account' : resolvedObj} WHERE Id = '${id18}'`,
                    badge: 'SOQL',
                    recordId: id18,
                    objectName: resolvedObj === 'Salesforce Record' ? '' : resolvedObj,
                    score: 900
                }
            );
        }

        // 2. Workspace & Safety Actions
        const toolNavActions =
            Array.isArray(workspaceTools) && workspaceTools.length > 0
                ? workspaceTools.map((t) => ({
                      id: `act_tab_${t.id}`,
                      type: 'switch-tab',
                      tab: t.id,
                      title: `Go to ${t.label}`,
                      subtitle: t.description || '',
                      badge: t.categoryLabel || 'Tool',
                      keywords: t.keywords || t.label
                  }))
                : DEFAULT_TOOL_NAV_ACTIONS;

        const actions = [
            ...toolNavActions,
            {
                id: 'act_toggle_rail',
                type: 'toggle-rail',
                title: 'Toggle Navigation Rail',
                subtitle: 'Expand or collapse the left tool navigation rail (Cmd+B / Ctrl+B)',
                badge: 'Layout',
                keywords: 'rail sidebar navigation collapse expand layout'
            },
            {
                id: 'act_toggle_theme',
                type: 'toggle-theme',
                title: isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode',
                subtitle: isDarkMode
                    ? 'Use the light Salesforce theme for OrgCockpit'
                    : 'Use the dark developer theme across all tabs and dialogs',
                badge: isDarkMode ? 'Light' : 'Dark',
                keywords: 'dark mode light theme appearance color night'
            },
            {
                id: 'act_toggle_local_time',
                type: 'toggle-local-time',
                title: 'Toggle Local Time / UTC Display',
                subtitle:
                    'Display timestamps in browser local time across OrgCockpit (exports always keep original UTC)',
                badge: 'Time',
                keywords: 'local time utc timezone timestamp date clock'
            },
            {
                id: 'act_health_limits',
                type: 'open-health',
                section: 'limits',
                title: 'View Org Limits Dashboard',
                subtitle: 'Inspect DailyApiRequests, Bulk V2, Storage MB, Email & Workflow thresholds',
                badge: 'Limits',
                keywords: 'org limits api requests storage threshold dashboard'
            },
            {
                id: 'act_health_async',
                type: 'open-health',
                section: 'async',
                title: 'Monitor Async Apex Jobs (Batch / Queueable / Future)',
                subtitle: 'Inspect AsyncApexJob progress, ExtendedStatus errors, and abort in-flight jobs',
                badge: 'Async',
                keywords: 'async apex job batch queueable future flex queue abort error'
            },
            {
                id: 'act_health_cron',
                type: 'open-health',
                section: 'scheduled',
                title: 'View Scheduled Jobs (CronTrigger)',
                subtitle: 'Inspect CronTrigger schedules, next fire times, and abort scheduled jobs',
                badge: 'Cron',
                keywords: 'scheduled cron trigger crontrigger abort next fire time'
            },
            {
                id: 'act_safe_mode',
                type: 'toggle-safe-mode',
                title: readOnlyMode
                    ? 'Disable Read-Only Safe Mode (Unlock Writes)'
                    : 'Enable Read-Only Safe Mode (Lock Writes)',
                subtitle: readOnlyMode
                    ? 'Allow inline editing, grid saves, Data Import, and destructive actions'
                    : 'Block all writes, deletes, imports, and user mutations in this org',
                badge: readOnlyMode ? 'Locked' : 'Unlocked',
                keywords: 'safe mode read only readonly lock unlock production guardrail'
            },
            {
                id: 'act_trace',
                type: 'enable-my-trace',
                title: 'Enable 30-Min Debug Trace Flag on My User',
                subtitle: 'Create or extend USER_DEBUG TraceFlag for your logged-in user',
                badge: 'TraceFlag',
                keywords: 'trace flag debug log enable user_debug'
            },
            {
                id: 'act_refresh_logs',
                type: 'refresh-logs',
                title: 'Refresh Apex Debug Logs',
                subtitle: 'Open Debug Logs tab and fetch latest ApexLog entries',
                badge: 'ApexLog',
                keywords: 'refresh debug logs apexlog'
            },
            {
                id: 'act_quick_users',
                type: 'open-quick-users',
                title: 'Toggle Quick Users Popover',
                subtitle: 'Open floating User search, LoginAs, and TraceFlag actions (Cmd+U / Ctrl+U)',
                badge: 'Popover',
                keywords: 'quick users popover loginas shortcut'
            },
            ...(this.isConsoleNavigation
                ? [
                      {
                          id: 'act_diff_console_tabs',
                          type: 'diff-console-tabs',
                          title: 'Diff Open Console Tabs',
                          subtitle:
                              'Compare two records currently open in adjacent Lightning Console tabs side-by-side',
                          badge: 'Console',
                          keywords: 'diff compare console tabs side by side records'
                      }
                  ]
                : []),
            ...(isInUtilityBar
                ? [
                      {
                          id: 'act_expand_utility',
                          type: 'toggle-utility-expand',
                          title: isUtilityExpanded ? 'Restore Utility Bar Panel Size' : 'Expand Utility Bar Panel',
                          subtitle: isUtilityExpanded
                              ? 'Shrink Utility Bar panel back to default size'
                              : 'Resize Utility Bar panel in-place without losing live state',
                          badge: isUtilityExpanded ? 'Restore' : 'Expand',
                          keywords: 'expand restore resize utility bar panel larger'
                      }
                  ]
                : []),
            {
                id: 'act_popout_window',
                type: 'pop-out-window',
                title: 'Pop Out to Separate Window',
                subtitle: 'Open detached OrgCockpit popup window carrying full workspace state',
                badge: 'Window',
                keywords: 'pop out separate window detach popup'
            },
            {
                id: 'act_popout_new_tab',
                type: 'pop-out-new-tab',
                title: 'Open Workspace in New Browser Tab',
                subtitle: 'Open full OrgCockpit in a new browser tab carrying workspace state',
                badge: 'New Tab',
                keywords: 'pop out new browser tab detach'
            },
            ...(isInUtilityBar
                ? [
                      {
                          id: 'act_popout',
                          type: 'pop-out-tab',
                          title: 'Open Full-Screen OrgCockpit Tab (This Tab)',
                          subtitle: 'Navigate current tab to full OrgCockpit preserving workspace state',
                          badge: 'Full Screen',
                          keywords: 'pop out full screen tab utility'
                      }
                  ]
                : [])
        ];

        actions.forEach((act) => {
            if (!intent && matchesSearch(term, act.title, act.subtitle, act.keywords)) {
                items.push({
                    ...act,
                    category: 'actions',
                    categoryLabel: 'Action',
                    score: lowerTerm && act.title.toLowerCase().includes(lowerTerm) ? 350 : 200
                });
            }
        });

        // 3. Saved Queries & History
        const seenQueries = new Set();
        (Array.isArray(savedQueries) ? savedQueries : []).forEach((sq) => {
            if (!sq || !sq.query || seenQueries.has(sq.query)) return;
            if ((!intent || intent === 'soql') && matchesSearch(term, sq.label, sq.query)) {
                seenQueries.add(sq.query);
                items.push({
                    id: `sq_${sq.id}`,
                    type: 'run-saved-query',
                    category: 'queries',
                    categoryLabel: 'Saved Query',
                    title: `Run Saved Query: ${sq.label}`,
                    subtitle: sq.query.replace(/\s+/g, ' ').slice(0, 110),
                    badge: 'Saved',
                    query: sq.query,
                    score: intent === 'soql' ? 650 : 420
                });
            }
        });

        (Array.isArray(queryHistory) ? queryHistory : []).forEach((hq) => {
            if (!hq || !hq.query || seenQueries.has(hq.query)) return;
            if ((!intent || intent === 'soql') && matchesSearch(term, hq.query, hq.preview)) {
                seenQueries.add(hq.query);
                items.push({
                    id: `hq_${hq.id}`,
                    type: 'run-saved-query',
                    category: 'queries',
                    categoryLabel: 'Recent Query',
                    title: `Run Recent Query: ${hq.preview || hq.query.slice(0, 60)}`,
                    subtitle: hq.query.replace(/\s+/g, ' ').slice(0, 110),
                    badge: 'History',
                    query: hq.query,
                    score: intent === 'soql' ? 550 : 300
                });
            }
        });

        // 4. Users & LoginAs
        (Array.isArray(users) ? users : []).forEach((u) => {
            if (!u || !u.id) return;
            if (
                (!intent || intent === 'users') &&
                matchesSearch(term, u.name, u.username, u.alias, u.profileName, u.id)
            ) {
                const userSub = [u.username, u.profileName].filter(Boolean).join(' • ');
                if (u.canLoginAs && u.loginAsUrl) {
                    items.push({
                        id: `u_login_${u.id}`,
                        type: 'login-as-user',
                        category: 'users',
                        categoryLabel: 'LoginAs',
                        title: `Login As: ${u.name}`,
                        subtitle: userSub || u.id,
                        badge: 'LoginAs',
                        userId: u.id,
                        loginAsUrl: u.loginAsUrl,
                        score: intent === 'users' ? 850 : lowerTerm ? 500 : 180
                    });
                }
                items.push({
                    id: `u_sel_${u.id}`,
                    type: 'select-user',
                    category: 'users',
                    categoryLabel: 'User',
                    title: `Manage User: ${u.name}`,
                    subtitle: userSub ? `${userSub} • Open in Users Tab` : 'Open in Users Tab',
                    badge: 'Users Tab',
                    userId: u.id,
                    score: intent === 'users' ? 780 : lowerTerm ? 440 : 150
                });
            }
        });

        // 4.5. Live Org Records (Global Search)
        if ((!intent || intent === 'records') && term.length >= 2) {
            (Array.isArray(recordResults) ? recordResults : []).forEach((rec) => {
                if (!rec || !rec.id) return;
                const matchedByServerTerm = Boolean(rec.searchTerm && lowerTerm && rec.searchTerm === lowerTerm);
                if (matchedByServerTerm || matchesSearch(term, rec.title, rec.subtitle, rec.objectName, rec.id)) {
                    items.push({
                        id: `org_rec_${rec.id}`,
                        type: 'inspect-record',
                        category: 'records',
                        categoryLabel: rec.objectName || 'Record',
                        title: rec.title || rec.id,
                        subtitle: [rec.subtitle, rec.id].filter(Boolean).join(' • '),
                        badge: 'Inspect',
                        recordId: rec.id,
                        score: intent === 'records' ? 920 : 620
                    });
                }
            });
        }

        // 5. SObjects (Metadata, SOQL, Data Import, Events & CDC)
        const isStreamingIntent = intent === 'events' || intent === 'publish';
        if (intent === 'events' && matchesSearch(term, 'ChangeEvents', 'All Change Events', 'cdc')) {
            items.push({
                id: 'evt_cdc_all',
                type: 'open-events',
                category: 'objects',
                categoryLabel: 'CDC',
                title: 'Stream CDC /data/ChangeEvents (All Change Events)',
                subtitle: 'Subscribe to all CDC-enabled objects in Events & CDC',
                badge: 'CDC',
                channel: '/data/ChangeEvents',
                channelType: 'cdc',
                openPublisher: false,
                score: 820
            });
        }

        const objSource = Array.isArray(allObjectsList) ? allObjectsList : [];
        const matchedObjects = [];
        for (const obj of objSource) {
            if (!obj || !obj.name) continue;
            const isPlatformEvent =
                obj.name.endsWith('__e') ||
                (obj.name.endsWith('Event') &&
                    !obj.name.endsWith('ChangeEvent') &&
                    obj.name !== 'Event' &&
                    !obj.queryable);
            const isChangeEvent = obj.name.endsWith('ChangeEvent');
            if (intent === 'events' && !isPlatformEvent && !isChangeEvent) continue;
            if (intent === 'publish' && (!isPlatformEvent || !obj.createable)) continue;

            if (matchesSearch(term, obj.name, obj.label, obj.keyPrefix)) {
                const nameLower = obj.name.toLowerCase();
                const labelLower = (obj.label || '').toLowerCase();
                const exactOrPrefix =
                    lowerTerm &&
                    (nameLower === lowerTerm ||
                        labelLower === lowerTerm ||
                        nameLower.startsWith(lowerTerm) ||
                        labelLower.startsWith(lowerTerm));
                matchedObjects.push({ obj, rank: exactOrPrefix ? 2 : 1, isPlatformEvent, isChangeEvent });
            }
        }
        matchedObjects.sort((a, b) => b.rank - a.rank || a.obj.name.localeCompare(b.obj.name));

        const topObjects = matchedObjects.slice(0, 10);
        const showSoqlObj = intent === 'soql' || (!intent && topObjects.length <= 5 && Boolean(lowerTerm));
        const showImportObj = intent === 'import';

        topObjects.forEach(({ obj, rank, isPlatformEvent, isChangeEvent }) => {
            if (!intent || intent === 'meta') {
                items.push({
                    id: `obj_meta_${obj.name}`,
                    type: 'open-metadata',
                    category: 'objects',
                    categoryLabel: 'Metadata',
                    title: `Metadata Explorer: ${obj.label || obj.name} (${obj.name})`,
                    subtitle: `Describe fields, formulas, picklists, and relationships for ${obj.name}`,
                    badge: obj.keyPrefix || 'SObject',
                    objectName: obj.name,
                    score: (intent === 'meta' ? 800 : 280) + rank * 60
                });
            }
            if (showSoqlObj) {
                items.push({
                    id: `obj_soql_${obj.name}`,
                    type: 'query-object',
                    category: 'objects',
                    categoryLabel: 'SOQL',
                    title: `Query ${obj.name} in SOQL`,
                    subtitle: `Open SELECT Id, Name, CreatedDate FROM ${obj.name} LIMIT 50`,
                    badge: 'SOQL',
                    objectName: obj.name,
                    score: (intent === 'soql' ? 760 : 250) + rank * 50
                });
            }
            if (showImportObj) {
                items.push({
                    id: `obj_imp_${obj.name}`,
                    type: 'import-object',
                    category: 'objects',
                    categoryLabel: 'Import',
                    title: `Import Data into ${obj.name}`,
                    subtitle: `Open Data Import targeting ${obj.name}`,
                    badge: 'Import',
                    objectName: obj.name,
                    score: 790 + rank * 50
                });
            }
            if (isPlatformEvent && (!intent || isStreamingIntent)) {
                if (intent !== 'publish') {
                    items.push({
                        id: `evt_stream_${obj.name}`,
                        type: 'open-events',
                        category: 'objects',
                        categoryLabel: 'Platform Event',
                        title: `Stream /event/${obj.name}`,
                        subtitle: `Subscribe to Platform Event channel /event/${obj.name} in Events & CDC`,
                        badge: 'Stream',
                        channel: `/event/${obj.name}`,
                        channelType: 'platform_event',
                        eventApiName: obj.name,
                        openPublisher: false,
                        score: (intent === 'events' ? 840 : 340) + rank * 50
                    });
                }
                if (obj.createable) {
                    items.push({
                        id: `evt_pub_${obj.name}`,
                        type: 'open-events',
                        category: 'objects',
                        categoryLabel: 'Publish Event',
                        title: `Publish ${obj.name}`,
                        subtitle: `Open Publish Event composer for /event/${obj.name}`,
                        badge: 'Publish',
                        channel: `/event/${obj.name}`,
                        channelType: 'platform_event',
                        eventApiName: obj.name,
                        openPublisher: true,
                        score: (intent === 'publish' ? 860 : intent === 'events' ? 810 : 330) + rank * 50
                    });
                }
            }
            if (isChangeEvent && (!intent || intent === 'events')) {
                items.push({
                    id: `evt_cdc_${obj.name}`,
                    type: 'open-events',
                    category: 'objects',
                    categoryLabel: 'CDC',
                    title: `Stream CDC /data/${obj.name}`,
                    subtitle: `Subscribe to Change Data Capture channel /data/${obj.name}`,
                    badge: 'CDC',
                    channel: `/data/${obj.name}`,
                    channelType: 'cdc',
                    openPublisher: false,
                    score: (intent === 'events' ? 830 : 320) + rank * 50
                });
            }
        });

        const filteredByCategory =
            activeCategory === 'all' ? items : items.filter((item) => item.category === activeCategory);

        filteredByCategory.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

        const sliced = filteredByCategory.slice(0, 30);
        this._baseCommandsCache = {
            searchTerm,
            activeCategory,
            allObjectsList,
            objectsCatalogVersion,
            keyPrefixMap,
            savedQueries,
            queryHistory,
            users,
            recordResults,
            readOnlyMode,
            isDarkMode,
            isInUtilityBar,
            isUtilityExpanded,
            workspaceTools,
            result: sliced
        };
        return sliced;
    }

    get computedCommands() {
        const sliced = this._getBaseCommands();
        const safeIdx = sliced.length > 0 ? Math.max(0, Math.min(this.highlightedIndex, sliced.length - 1)) : -1;

        return sliced.map((item, idx) => ({
            ...item,
            itemClass: `cmd-item${idx === safeIdx ? ' highlighted' : ''}`,
            index: idx
        }));
    }

    get hasCommands() {
        return this._getBaseCommands().length > 0;
    }

    handleCategoryClick(event) {
        const cat = event.currentTarget.dataset.cat;
        if (!cat) return;
        this.activeCategory = cat;
        this.highlightedIndex = 0;
    }

    handleSearchInput(event) {
        this.searchTerm = event.target.value || '';
        this.highlightedIndex = 0;

        const trimmed = this.searchTerm.trim();
        const { intent, term } = parseIntent(trimmed);
        const isRecordId = isValidSalesforceId(trimmed);
        const isNonUserId = isRecordId && !trimmed.startsWith('005');
        const isUserScope =
            (!intent || intent === 'users') && (this.activeCategory === 'all' || this.activeCategory === 'users');
        const shouldSearchUsers =
            this.bridgeReady &&
            isUserScope &&
            !isNonUserId &&
            (term.length >= 2 || (intent === 'users' && term.length >= 1));
        if (this._userSearchTimer) {
            clearTimeout(this._userSearchTimer);
            this._userSearchTimer = null;
        }
        if (shouldSearchUsers) {
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            this._userSearchTimer = setTimeout(() => {
                this._userSearchTimer = null;
                this.dispatchEvent(new CustomEvent('searchusers', { detail: { searchTerm: term } }));
            }, 200);
        }

        const isRecordScope =
            (!intent || intent === 'records') && (this.activeCategory === 'all' || this.activeCategory === 'records');
        const shouldSearchRecords = this.bridgeReady && isRecordScope && !isRecordId && term.length >= 2;
        if (this._recordSearchTimer) {
            clearTimeout(this._recordSearchTimer);
            this._recordSearchTimer = null;
        }
        if (shouldSearchRecords) {
            // eslint-disable-next-line @lwc/lwc/no-async-operation
            this._recordSearchTimer = setTimeout(() => {
                this._recordSearchTimer = null;
                this.dispatchEvent(new CustomEvent('searchrecords', { detail: { searchTerm: term } }));
            }, 250);
        }
    }

    handleKeyDown(event) {
        const list = this.computedCommands;
        if (event.key === 'ArrowDown') {
            if (list.length > 0) {
                event.preventDefault();
                this.highlightedIndex = (this.highlightedIndex + 1) % list.length;
            }
            return;
        }
        if (event.key === 'ArrowUp') {
            if (list.length > 0) {
                event.preventDefault();
                this.highlightedIndex = (this.highlightedIndex - 1 + list.length) % list.length;
            }
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const safeIdx = Math.max(0, Math.min(this.highlightedIndex, list.length - 1));
            const target = list[safeIdx];
            if (target) {
                this.executeCommand(target);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            this.handleClose();
        }
    }

    handleItemClick(event) {
        const cmdId = event.currentTarget.dataset.id;
        const target = this.computedCommands.find((c) => c.id === cmdId);
        if (target) {
            this.executeCommand(target);
        }
    }

    handleItemMouseEnter(event) {
        const idx = Number(event.currentTarget.dataset.index);
        if (Number.isInteger(idx) && idx >= 0) {
            this.highlightedIndex = idx;
        }
    }

    executeCommand(command) {
        this.dispatchEvent(new CustomEvent('executecommand', { detail: command }));
    }

    handleClose() {
        this.dispatchEvent(new CustomEvent('close'));
    }

    handleModalClick(event) {
        event.stopPropagation();
    }
}
