import { createElement } from 'lwc';
import { subscribe } from 'lightning/empApi';
import { emitPageReference, mockNavigate } from 'lightning/navigation';
import { EnclosingUtilityId, getInfo, minimize, updatePanel, updateUtility } from 'lightning/platformUtilityBarApi';
import {
    EnclosingTabId,
    IsConsoleNavigation,
    getAllTabInfo,
    getFocusedTabInfo,
    openSubtab,
    openTab,
    refreshTab,
    setTabIcon,
    setTabLabel
} from 'lightning/platformWorkspaceApi';
import OrgCockpitConsole from 'c/orgCockpitConsole';
import {
    HANDOFF_KEY_PREFIX,
    LIVE_RECORD_KEY_PREFIX,
    PINNED_TOOLS_PREF_KEY,
    RAIL_COLLAPSED_PREF_KEY,
    THEME_PREF_KEY
} from '../workspaceHandoff';

jest.mock('@salesforce/customPermission/OrgCockpit_Access', () => ({ default: true }), { virtual: true });

async function flushPromises(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const TEST_ACCOUNT_DESCRIBE = {
    name: 'Account',
    label: 'Account',
    keyPrefix: '001',
    fields: [
        { name: 'Id', label: 'Account ID', type: 'id', createable: false, updateable: false, idLookup: true },
        {
            name: 'Name',
            label: 'Account Name',
            type: 'string',
            createable: true,
            updateable: true,
            nillable: false,
            defaultedOnCreate: false
        },
        {
            name: 'Description',
            label: 'Description',
            type: 'textarea',
            createable: true,
            updateable: true,
            nillable: true
        },
        {
            name: 'Industry',
            label: 'Industry',
            type: 'picklist',
            createable: true,
            updateable: true,
            nillable: true,
            restrictedPicklist: true,
            picklistValues: [
                { value: 'Technology', label: 'Technology', active: true },
                { value: 'Energy', label: 'Energy', active: true }
            ]
        },
        {
            name: 'IsActive__c',
            label: 'Active',
            type: 'boolean',
            createable: true,
            updateable: true,
            nillable: false
        }
    ]
};

function setupMockBridge(element, customRestHandler = null, bridgeData = {}) {
    const iframe = element.shadowRoot.querySelector('iframe.bridge-iframe');
    const src = iframe.getAttribute('src') || '';
    const match = /[?&]bridgeId=([^&]+)/.exec(src);
    const bridgeId = match ? decodeURIComponent(match[1]) : '';
    const calls = [];
    const mockPostMessage = jest.fn((msg) => {
        if (!msg || msg.source !== 'ORGCOCKPIT_LWC') return;
        calls.push(msg);
        let data = {};
        if (msg.action === 'COMETD_SUBSCRIBE') {
            data = {
                channel: msg.payload?.channel,
                replayId: msg.payload?.replayId,
                clientId: 'mock-cometd-client',
                transport: 'cometd_bridge'
            };
        } else if (msg.action === 'COMETD_UNSUBSCRIBE' || msg.action === 'COMETD_DISCONNECT') {
            data = { ok: true };
        }
        if (msg.action === 'REST_REQUEST' && typeof customRestHandler === 'function') {
            const custom = customRestHandler(msg.payload || {});
            if (custom !== undefined) {
                data = custom;
            }
        }
        if (msg.action === 'REST_REQUEST' && Object.keys(data).length === 0) {
            if (msg.payload?.path === '/sobjects/') {
                data = {
                    body: {
                        sobjects: [
                            {
                                name: 'Account',
                                label: 'Account',
                                keyPrefix: '001',
                                createable: true,
                                updateable: true,
                                deletable: true,
                                queryable: true
                            },
                            {
                                name: 'User',
                                label: 'User',
                                keyPrefix: '005',
                                createable: false,
                                updateable: true,
                                deletable: false,
                                queryable: true
                            }
                        ]
                    }
                };
            } else if (msg.payload?.path === '/sobjects/Account/describe') {
                data = { body: TEST_ACCOUNT_DESCRIBE };
            }
        }
        window.dispatchEvent(
            new MessageEvent('message', {
                data: {
                    source: 'ORGCOCKPIT_BRIDGE',
                    bridgeId,
                    requestId: msg.requestId,
                    ok: true,
                    data
                }
            })
        );
    });
    Object.defineProperty(iframe, 'contentWindow', {
        value: { postMessage: mockPostMessage },
        configurable: true
    });
    window.dispatchEvent(
        new MessageEvent('message', {
            data: {
                source: 'ORGCOCKPIT_BRIDGE',
                bridgeId,
                type: 'BRIDGE_READY',
                data: {
                    username: 'dev@example.com',
                    userId: '0050I00000ADMINAAA',
                    orgId: '00D0I0000000001AAA',
                    orgName: 'Acme Corp',
                    isSandbox: true,
                    ...bridgeData
                }
            }
        })
    );
    return { mockPostMessage, calls, bridgeId };
}

describe('c-org-cockpit-console (authorized)', () => {
    afterEach(() => {
        window.sessionStorage.clear();
        window.localStorage.clear();
        jest.restoreAllMocks();
        EnclosingUtilityId.emit(null);
        EnclosingTabId.emit(null);
        IsConsoleNavigation.emit(false);
        emitPageReference({ state: {}, attributes: {} });
        updatePanel.mockClear();
        updateUtility.mockClear();
        minimize.mockClear();
        getInfo.mockReset();
        getInfo.mockResolvedValue({ panelWidth: 1150, panelHeight: 680 });
        getAllTabInfo.mockReset();
        getAllTabInfo.mockResolvedValue([]);
        getFocusedTabInfo.mockReset();
        getFocusedTabInfo.mockResolvedValue(null);
        openSubtab.mockClear();
        openTab.mockClear();
        refreshTab.mockClear();
        setTabLabel.mockClear();
        setTabIcon.mockClear();
        mockNavigate.mockClear();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('renders bridge iframe, logical tab order, and header Global Search trigger without 15/18-ID jumper', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const iframe = element.shadowRoot.querySelector('iframe.bridge-iframe');
        expect(iframe).not.toBeNull();
        expect(iframe.getAttribute('src')).toMatch(/^\/apex\/OrgCockpitBridge\?bridgeId=/);

        const navTabs = Array.from(element.shadowRoot.querySelectorAll('nav.devtools-nav button.nav-tab'));
        expect(navTabs).toHaveLength(8);
        expect(navTabs.map((t) => t.dataset.tab)).toEqual([
            'record',
            'soql',
            'import',
            'metadata',
            'logs',
            'events',
            'health',
            'users'
        ]);

        expect(element.shadowRoot.querySelector('.header-quick-jumper')).toBeNull();
        expect(element.shadowRoot.querySelector('input.jumper-input')).toBeNull();
        expect(element.shadowRoot.querySelector('button.header-global-search')).not.toBeNull();
    });

    it('supports Value Modes, virtual Fixed/Null fields, Skip Non-Key Fields, and Data Preview in Data Import', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        setupMockBridge(element);
        await flushPromises();

        // Switch to Data Import tab
        const importTabBtn = element.shadowRoot.querySelector('button.nav-tab[data-tab="import"]');
        importTabBtn.click();
        await flushPromises(12);

        const importCmp = element.shadowRoot.querySelector('[data-tool-component="import"]');
        expect(importCmp).not.toBeNull();

        // Switch action to Update
        const updateBtn = importCmp.shadowRoot.querySelector('button[data-action="update"]');
        updateBtn.click();
        await flushPromises();

        // Paste CSV rows
        const editor = importCmp.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Id,Name,Industry\n001000000000001AAA,Acme,\n001000000000002AAA,Beta,Energy';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        // Id row should show From Data (Key) without a value-mode select; Name and Industry should have value-mode selects
        expect(importCmp.shadowRoot.querySelector('.import-value-mode-select[data-col="Id"]')).toBeNull();
        expect(importCmp.shadowRoot.querySelector('.import-value-mode-select[data-col="Name"]')).not.toBeNull();
        const industryModeSelect = importCmp.shadowRoot.querySelector('.import-value-mode-select[data-col="Industry"]');
        expect(industryModeSelect).not.toBeNull();
        expect(importCmp.shadowRoot.textContent).toContain('From Data (Key)');

        // Set Industry to Default if Blank -> picklist dropdown -> select Technology
        industryModeSelect.value = 'default_if_blank';
        industryModeSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        const industryPicklist = importCmp.shadowRoot.querySelector('.import-override-select[data-col="Industry"]');
        expect(industryPicklist).not.toBeNull();
        const picklistValues = Array.from(industryPicklist.querySelectorAll('option')).map((o) => o.value);
        expect(picklistValues).toContain('Technology');
        industryPicklist.value = 'Technology';
        industryPicklist.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        // Click Skip Non-Key Fields
        const findBtn = (label) =>
            Array.from(importCmp.shadowRoot.querySelectorAll('lightning-button')).find(
                (b) => b.label === label || b.getAttribute('label') === label
            );
        findBtn('Skip Non-Key Fields').click();
        await flushPromises();

        expect(importCmp.shadowRoot.querySelector('.import-mapping-select[data-col="Id"]').value).toBe('Id');
        expect(importCmp.shadowRoot.querySelector('.import-mapping-select[data-col="Name"]').value).toBe('__SKIP__');
        expect(importCmp.shadowRoot.querySelector('.import-mapping-select[data-col="Industry"]').value).toBe(
            '__SKIP__'
        );

        // Add first virtual constant/null field -> Description -> Set to Null
        findBtn('Add Fixed / Null Field').click();
        await flushPromises();

        let constantRows = importCmp.shadowRoot.querySelectorAll('tr.row-constant');
        expect(constantRows).toHaveLength(1);
        const descCol = constantRows[0].querySelector('.import-mapping-select').dataset.col;
        const descTargetSelect = constantRows[0].querySelector('.import-mapping-select');
        descTargetSelect.value = 'Description';
        descTargetSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        const descModeSelect = importCmp.shadowRoot.querySelector(`.import-value-mode-select[data-col="${descCol}"]`);
        descModeSelect.value = 'null';
        descModeSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();
        expect(importCmp.shadowRoot.textContent).toContain('NULL (#N/A) for all rows');

        // Add second virtual constant field -> IsActive__c -> boolean select -> false
        findBtn('Add Fixed / Null Field').click();
        await flushPromises();

        constantRows = importCmp.shadowRoot.querySelectorAll('tr.row-constant');
        expect(constantRows).toHaveLength(2);
        const activeCol = constantRows[1].querySelector('.import-mapping-select').dataset.col;
        const activeTargetSelect = constantRows[1].querySelector('.import-mapping-select');
        activeTargetSelect.value = 'IsActive__c';
        activeTargetSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        const activeBoolSelect = importCmp.shadowRoot.querySelector(`.import-override-select[data-col="${activeCol}"]`);
        expect(activeBoolSelect).not.toBeNull();
        activeBoolSelect.value = 'false';
        activeBoolSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        // Switch to Data Preview sub-tab and verify resolved headers and row cells
        importCmp.shadowRoot.querySelector('button[data-sub="preview"]').click();
        await flushPromises();

        const previewHeaders = Array.from(importCmp.shadowRoot.querySelectorAll('.dev-table thead th')).map((th) =>
            th.textContent.trim()
        );
        expect(previewHeaders).toEqual(['#', 'Status', 'Id', 'Description', 'IsActive__c', 'Validation Detail']);

        const previewRowCells = Array.from(
            importCmp.shadowRoot.querySelectorAll('.dev-table tbody tr:first-child td')
        ).map((td) => td.textContent.trim());
        expect(previewRowCells).toContain('001000000000001AAA');
        expect(previewRowCells).toContain('#N/A');
        expect(previewRowCells).toContain('false');

        // Switch back to Field Mapping and remove one virtual row
        importCmp.shadowRoot.querySelector('button[data-sub="mapping"]').click();
        await flushPromises();

        const removeBtn = importCmp.shadowRoot.querySelector(
            `button[title="Remove constant field"][data-col="${descCol}"]`
        );
        removeBtn.click();
        await flushPromises();

        expect(importCmp.shadowRoot.querySelectorAll('tr.row-constant')).toHaveLength(1);
    });

    it('renders Log Visualiser in Tab 4, supports collapsible sidebar, pasted log visualisation, and cross-tab events', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        setupMockBridge(element);
        await flushPromises();

        // Switch to Debug Logs & Trace Flags tab
        element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"]').click();
        await flushPromises(12);

        const visualiser = element.shadowRoot.querySelector('[data-tool-component="logs"]');
        expect(visualiser).not.toBeNull();

        // Toggle sidebar collapse
        const findBtn = (label) =>
            Array.from(element.shadowRoot.querySelectorAll('lightning-button')).find(
                (b) => b.label === label || b.getAttribute('label') === label
            );
        element.shadowRoot.querySelector('button[data-action="toggle-log-sidebar"]').click();
        await flushPromises();
        expect(element.shadowRoot.querySelector('.split-layout.sidebar-collapsed')).not.toBeNull();

        // Open Paste Log drawer and visualise pasted log
        element.shadowRoot
            .querySelector('c-sf-action-menu[data-action="log-import-menu"]')
            .dispatchEvent(new CustomEvent('select', { detail: { id: 'paste-log' } }));
        await flushPromises();
        const pasteEditor = element.shadowRoot.querySelector('textarea.log-paste-editor');
        expect(pasteEditor).not.toBeNull();
        const sampleLog = [
            '62.0 APEX_CODE,FINEST;DB,INFO',
            '12:00:00.00 (1000000)|EXECUTION_STARTED',
            '12:00:00.01 (2000000)|SOQL_EXECUTE_BEGIN|[5]|Aggregations:0|SELECT Id FROM Account LIMIT 1',
            '12:00:00.02 (8000000)|SOQL_EXECUTE_END|[5]|Rows:1',
            '12:00:00.03 (9000000)|EXECUTION_FINISHED'
        ].join('\n');
        pasteEditor.value = sampleLog;
        pasteEditor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        findBtn('Visualise Pasted Log').click();
        await flushPromises();

        expect(visualiser.rawLogBody).toBe(sampleLog);
        expect(visualiser.shadowRoot.textContent).toContain('Pasted Debug Log');

        // Dispatch openquery from visualiser -> switches to SOQL tab
        visualiser.dispatchEvent(new CustomEvent('openquery', { detail: { query: 'SELECT Id FROM Contact LIMIT 1' } }));
        await flushPromises();
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"].active')).not.toBeNull();

        // Dispatch inspectrecord from visualiser -> switches to Record Inspector tab
        visualiser.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId: '0015g00000ABCDE' } }));
        await flushPromises();
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="record"].active')).not.toBeNull();
    });

    it('supports Users tab search, actions, PSet assignment, and synchronized Header Quick Users popover', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        let debugModeEnabled = false;
        let hasTraceFlag = false;
        const assignments = [];
        const restCalls = [];

        setupMockBridge(element, (payload) => {
            restCalls.push(payload);
            const path = payload.path || '';
            const method = payload.method || 'GET';
            const decoded = decodeURIComponent(path);

            if (path.startsWith('/query/?q=') && decoded.includes('UserPreferencesUserDebugModePref')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '005000000000002AAA',
                                Name: 'Jordan Taylor',
                                Alias: 'jtaylor',
                                Username: 'jordan.taylor@example.com',
                                Email: 'jordan.taylor@example.com',
                                IsActive: true,
                                UserType: 'Standard',
                                ProfileId: '00e0I0000000001AAA',
                                Profile: { Name: 'System Administrator' },
                                UserRoleId: '00E0I0000000001AAA',
                                UserRole: { Name: 'All Internal Users' },
                                LanguageLocaleKey: 'en_US',
                                LocaleSidKey: 'en_AU',
                                UserPreferencesUserDebugModePref: debugModeEnabled
                            }
                        ]
                    }
                };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM User')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '0050I00000ADMINAAA',
                                Name: 'Admin User',
                                Alias: 'admin',
                                Username: 'dev@example.com',
                                Email: 'dev@example.com',
                                IsActive: true,
                                UserType: 'Standard',
                                Profile: { Name: 'System Administrator' }
                            },
                            {
                                Id: '005000000000002AAA',
                                Name: 'Jordan Taylor',
                                Alias: 'jtaylor',
                                Username: 'jordan.taylor@example.com',
                                Email: 'jordan.taylor@example.com',
                                IsActive: true,
                                UserType: 'Standard',
                                Profile: { Name: 'System Administrator' }
                            }
                        ]
                    }
                };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM UserLogin')) {
                return {
                    body: {
                        records: [{ Id: '0Yw000000000001AAA', UserId: '005000000000002AAA', IsFrozen: false }]
                    }
                };
            }
            if (path.startsWith('/tooling/query/?q=') && decoded.includes('FROM TraceFlag')) {
                if (!hasTraceFlag) return { body: { records: [] } };
                return {
                    body: {
                        records: [
                            {
                                Id: '7tf000000000001AAA',
                                ExpirationDate: new Date(Date.now() + 30 * 60000).toISOString(),
                                DebugLevelId: '7dl000000000001AAA',
                                DebugLevel: { MasterLabel: 'OrgCockpit Debug' }
                            }
                        ]
                    }
                };
            }
            if (path.startsWith('/tooling/query/?q=') && decoded.includes('FROM DebugLevel')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '7dl000000000001AAA',
                                DeveloperName: 'OrgCockpit_Debug',
                                MasterLabel: 'OrgCockpit Debug'
                            }
                        ]
                    }
                };
            }
            if (path === '/tooling/sobjects/TraceFlag' && method === 'POST') {
                hasTraceFlag = true;
                return { body: { id: '7tf000000000001AAA' } };
            }
            if (path === '/sobjects/User/005000000000002AAA' && method === 'PATCH') {
                debugModeEnabled = Boolean(payload.body && payload.body.UserPreferencesUserDebugModePref);
                return { body: null };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM PermissionSetAssignment')) {
                return { body: { records: [...assignments] } };
            }
            if (path.startsWith('/query/?q=') && decoded.includes('FROM PermissionSet WHERE')) {
                return {
                    body: {
                        records: [
                            { Id: '0PS000000000002AAA', Name: 'Sales_Console', Label: 'Sales Console', Type: 'Regular' }
                        ]
                    }
                };
            }
            if (path === '/sobjects/PermissionSetAssignment' && method === 'POST') {
                assignments.push({
                    Id: '0Pa000000000002AAA',
                    PermissionSetId: '0PS000000000002AAA',
                    PermissionSet: {
                        Name: 'Sales_Console',
                        Label: 'Sales Console',
                        IsOwnedByProfile: false
                    }
                });
                return { body: { id: '0Pa000000000002AAA' } };
            }
            if (path.startsWith('/tooling/query/?q=') && decoded.includes('FROM ApexLog')) {
                return {
                    body: {
                        records: [
                            {
                                Id: '07L000000000001AAA',
                                Operation: 'Apex',
                                Status: 'Success',
                                LogLength: 1024,
                                StartTime: '2026-11-23T10:00:00.000Z',
                                LogUser: { Name: 'Jordan Taylor' }
                            }
                        ]
                    }
                };
            }
            if (path === '/sobjects/User/describe') {
                return {
                    body: {
                        name: 'User',
                        label: 'User',
                        keyPrefix: '005',
                        fields: [
                            { name: 'Id', label: 'User ID', type: 'id' },
                            { name: 'Name', label: 'Full Name', type: 'string' }
                        ]
                    }
                };
            }
            if (path === '/sobjects/User/005000000000002AAA' && method === 'GET') {
                return {
                    body: {
                        Id: '005000000000002AAA',
                        Name: 'Jordan Taylor'
                    }
                };
            }
            return undefined;
        });
        await flushPromises();

        // Switch to Users tab
        element.shadowRoot.querySelector('button.nav-tab[data-tab="users"]').click();
        await flushPromises(18);

        const usersTabCmp = element.shadowRoot.querySelector('[data-tool-component="users"]');
        expect(usersTabCmp).not.toBeNull();
        expect(usersTabCmp.shadowRoot.querySelectorAll('.user-result-item')).toHaveLength(2);

        // Select Jordan Taylor
        const jordanItem = Array.from(usersTabCmp.shadowRoot.querySelectorAll('.user-result-item')).find((btn) =>
            btn.textContent.includes('Jordan Taylor')
        );
        jordanItem.click();
        await flushPromises(16);

        expect(usersTabCmp.shadowRoot.textContent).toContain('005000000000002AAA');
        expect(usersTabCmp.shadowRoot.textContent).toContain('🇺🇸');
        expect(usersTabCmp.shadowRoot.textContent).toContain('🇦🇺');

        // Enable Debug Mode
        const debugBtn = Array.from(usersTabCmp.shadowRoot.querySelectorAll('button.seg-btn')).find((b) =>
            b.textContent.includes('Enable Debug Mode')
        );
        debugBtn.click();
        await flushPromises(12);
        expect(debugModeEnabled).toBe(true);
        expect(usersTabCmp.shadowRoot.textContent).toContain('Disable Debug Mode');

        // Enable Logs
        const enableLogsBtn = Array.from(usersTabCmp.shadowRoot.querySelectorAll('button.seg-btn')).find((b) =>
            b.textContent.includes('Enable Logs')
        );
        enableLogsBtn.click();
        await flushPromises(16);
        expect(hasTraceFlag).toBe(true);
        expect(usersTabCmp.shadowRoot.textContent).toContain('Logs Active');

        // Open PSet drawer and assign Sales Console
        const psetBtn = usersTabCmp.shadowRoot.querySelector('button[data-drawer="pset"]');
        psetBtn.click();
        await flushPromises(16);

        const permSelect = usersTabCmp.shadowRoot.querySelector('.perm-select');
        permSelect.value = '0PS000000000002AAA';
        permSelect.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        usersTabCmp.shadowRoot.querySelector('.perm-assign-btn').click();
        await flushPromises(16);
        expect(usersTabCmp.shadowRoot.textContent).toContain('Sales Console');

        // Switch to SOQL tab and open Header Quick Users popover -> synced with Jordan Taylor
        element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"]').click();
        await flushPromises(10);

        element.shadowRoot.querySelector('button.quick-user-trigger').click();
        await flushPromises(12);

        const popoverCmp = element.shadowRoot.querySelector('[data-tool-component="quick-users"]');
        expect(popoverCmp).not.toBeNull();
        expect(popoverCmp.shadowRoot.textContent).toContain('Jordan Taylor');

        // Click User Logs in popover -> closes popover, switches to Debug Logs tab with User filter
        Array.from(popoverCmp.shadowRoot.querySelectorAll('button.seg-btn'))
            .find((b) => b.textContent.trim() === 'User Logs')
            .click();
        await flushPromises(16);

        expect(element.shadowRoot.querySelector('.quick-user-popover')).toBeNull();
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"].active')).not.toBeNull();
        const filterChip = element.shadowRoot.querySelector('.user-log-filter-chip');
        expect(filterChip).not.toBeNull();
        expect(filterChip.textContent).toContain('Jordan Taylor');
        expect(
            restCalls.some(
                (c) =>
                    c.path.startsWith('/tooling/query/?q=') &&
                    decodeURIComponent(c.path).includes("LogUserId = '005000000000002AAA'")
            )
        ).toBe(true);

        // Clear user filter chip
        filterChip.querySelector('button.query-tab-close').click();
        await flushPromises(12);
        expect(element.shadowRoot.querySelector('.user-log-filter-chip')).toBeNull();

        // Reopen popover -> click Inspect -> switches to Record Inspector tab
        element.shadowRoot.querySelector('button.quick-user-trigger').click();
        await flushPromises(12);
        const popoverCmp2 = element.shadowRoot.querySelector('[data-tool-component="quick-users"]');
        popoverCmp2.shadowRoot.querySelector('.id-action-link').click();
        await flushPromises(16);

        expect(element.shadowRoot.querySelector('.quick-user-popover')).toBeNull();
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="record"].active')).not.toBeNull();

        // Reopen popover and dismiss with Escape key, then toggle via Ctrl+U / Cmd+U
        element.shadowRoot.querySelector('button.quick-user-trigger').click();
        await flushPromises(12);
        expect(element.shadowRoot.querySelector('.quick-user-popover')).not.toBeNull();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await flushPromises();
        expect(element.shadowRoot.querySelector('.quick-user-popover')).toBeNull();

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', ctrlKey: true }));
        await flushPromises(12);
        expect(element.shadowRoot.querySelector('.quick-user-popover')).not.toBeNull();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', metaKey: true }));
        await flushPromises();
        expect(element.shadowRoot.querySelector('.quick-user-popover')).toBeNull();
    });

    it('enforces Production Org Guardrails, auto-enables Read-Only Safe Mode, and gates Production DELETE with typed confirmation', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const deletedIds = [];
        setupMockBridge(
            element,
            (payload) => {
                if (
                    payload.path === '/composite/sobjects?ids=001000000000001AAA&allOrNone=false' &&
                    payload.method === 'DELETE'
                ) {
                    deletedIds.push('001000000000001AAA');
                    return { body: [{ id: '001000000000001AAA', success: true }] };
                }
                return undefined;
            },
            {
                isSandbox: false,
                organizationType: 'Enterprise Edition',
                instanceName: 'NA99',
                orgName: 'Global Prod'
            }
        );
        await flushPromises(10);

        const header = element.shadowRoot.querySelector('header.devtools-header');
        expect(header.classList.contains('env-production')).toBe(true);
        expect(element.shadowRoot.textContent).toContain('PRODUCTION • NA99');
        expect(element.shadowRoot.querySelector('.prod-guard-banner.safe')).not.toBeNull();
        expect(element.shadowRoot.querySelector('.safe-mode-trigger').textContent).toContain('Safe Mode: ON');

        // Child Import tab starts locked in Safe Mode
        element.shadowRoot.querySelector('button.nav-tab[data-tab="import"]').click();
        await flushPromises(12);
        const importCmp = element.shadowRoot.querySelector('[data-tool-component="import"]');
        importCmp.shadowRoot.querySelector('button[data-action="delete"]').click();
        await flushPromises();
        const editor = importCmp.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Id\n001000000000001AAA';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const findRunBtn = () =>
            Array.from(importCmp.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
                String(b.label || '').startsWith('Run ')
            );
        expect(findRunBtn().disabled).toBe(true);

        // Unlock Writes in banner
        element.shadowRoot.querySelector('.prod-banner-btn').click();
        await flushPromises();
        expect(element.shadowRoot.querySelector('.safe-mode-trigger').textContent).toContain('Safe Mode: OFF');
        expect(findRunBtn().disabled).toBe(false);

        // Attempt Production Delete -> opens Safety Modal requiring typed 'DELETE'
        findRunBtn().click();
        await flushPromises();

        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Production Bulk Delete');
        const confirmBtn = modal.querySelector('.safety-confirm-btn');
        expect(confirmBtn.disabled).toBe(true);

        const keywordInput = modal.querySelector('.safety-keyword-input');
        keywordInput.value = 'DELETE';
        keywordInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(modal.querySelector('.safety-confirm-btn').disabled).toBe(false);

        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(12);

        expect(element.shadowRoot.querySelector('.safety-modal-dialog')).toBeNull();
        expect(deletedIds).toEqual(['001000000000001AAA']);
    });

    it('opens Global Command Palette with Ctrl+K and executes Record, Metadata, and Safe Mode commands', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        setupMockBridge(element, (payload) => {
            if (payload.path === '/sobjects/Account/0015g00000ABCDEAA5' && (payload.method || 'GET') === 'GET') {
                return { body: { Id: '0015g00000ABCDEAA5', Name: 'Acme Command' } };
            }
            return undefined;
        });
        await flushPromises(10);

        // Open Command Palette via Ctrl+K
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
        await flushPromises(10);

        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        expect(palette).not.toBeNull();

        // Inspect 15-char ID through Command Palette
        const searchInput = palette.shadowRoot.querySelector('.cmd-search-input');
        searchInput.value = '0015g00000ABCDE';
        searchInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises(12);

        expect(element.shadowRoot.querySelector('[data-tool-component="command-palette"]')).toBeNull();
        const inspector = element.shadowRoot.querySelector('[data-tool-component="record"]');
        expect(inspector.shadowRoot.textContent).toContain('Acme Command');

        // Reopen via header button and jump to Metadata Explorer for Account
        element.shadowRoot.querySelector('.cmd-palette-trigger').click();
        await flushPromises(10);
        const palette2 = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        const input2 = palette2.shadowRoot.querySelector('.cmd-search-input');
        input2.value = 'meta Account';
        input2.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises(12);

        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="metadata"].active')).not.toBeNull();
        const metaCmp = element.shadowRoot.querySelector('[data-tool-component="metadata"]');
        expect(metaCmp.shadowRoot.textContent).toContain('Industry');
    });

    it('supports Events & CDC persistent live badge, Production publish confirmation, Command Palette, and Metadata handoff', async () => {
        let capturedCallback = null;
        subscribe.mockImplementation((channel, replayId, cb) => {
            capturedCallback = cb;
            return Promise.resolve({ channel, replayId });
        });

        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const publishedPayloads = [];
        setupMockBridge(
            element,
            (payload) => {
                const path = payload.path || '';
                const method = payload.method || 'GET';
                if (path === '/sobjects/') {
                    return {
                        body: {
                            sobjects: [
                                {
                                    name: 'Account',
                                    label: 'Account',
                                    keyPrefix: '001',
                                    createable: true,
                                    updateable: true,
                                    deletable: true,
                                    queryable: true
                                },
                                {
                                    name: 'Order_Created__e',
                                    label: 'Order Created',
                                    custom: true,
                                    createable: true,
                                    queryable: false
                                }
                            ]
                        }
                    };
                }
                if (path === '/sobjects/Order_Created__e/describe') {
                    return {
                        body: {
                            name: 'Order_Created__e',
                            label: 'Order Created',
                            fields: [
                                {
                                    name: 'Order_Id__c',
                                    label: 'Order ID',
                                    type: 'string',
                                    nillable: false,
                                    defaultedOnCreate: false,
                                    createable: true
                                }
                            ]
                        }
                    };
                }
                if (path === '/sobjects/Order_Created__e' && method === 'POST') {
                    publishedPayloads.push(payload.body);
                    return { body: { id: 'e00xx0000000099AAA', success: true, errors: [] } };
                }
                return undefined;
            },
            {
                isSandbox: false,
                organizationType: 'Enterprise Edition',
                instanceName: 'NA99',
                orgName: 'Global Prod'
            }
        );
        await flushPromises(12);

        // Open Command Palette and run `publish Order_Created__e` -> switches to Events Publisher
        element.shadowRoot.querySelector('.cmd-palette-trigger').click();
        await flushPromises(10);
        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        const cmdInput = palette.shadowRoot.querySelector('.cmd-search-input');
        cmdInput.value = 'publish Order_Created__e';
        cmdInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        cmdInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises(14);

        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="events"].active')).not.toBeNull();
        const streamer = element.shadowRoot.querySelector('[data-tool-component="events"]');
        expect(streamer).not.toBeNull();
        expect(streamer.shadowRoot.querySelector('.workbench-tab[data-tab="publisher"].active')).not.toBeNull();

        // Subscribe to /event/Order_Created__e, switch back to Record tab, and receive event -> live badge updates
        Array.from(streamer.shadowRoot.querySelectorAll('lightning-button'))
            .find((b) => b.label === 'Subscribe')
            .click();
        await flushPromises();
        expect(capturedCallback).toEqual(expect.any(Function));

        element.shadowRoot.querySelector('button.nav-tab[data-tab="record"]').click();
        await flushPromises();
        capturedCallback({
            channel: '/event/Order_Created__e',
            data: { event: { replayId: 500 }, payload: { Order_Id__c: 'ORD-500' } }
        });
        await flushPromises();

        const livePill = element.shadowRoot.querySelector('button.nav-tab[data-tab="events"] .nav-live-pill');
        expect(livePill).not.toBeNull();
        expect(livePill.textContent).toContain('1 live');
        expect(livePill.textContent).toContain('1');

        // Jump to Metadata Explorer for Order_Created__e -> click Stream / Publish Event -> opens Events & CDC
        element.shadowRoot.querySelector('button.nav-tab[data-tab="metadata"]').click();
        await flushPromises(12);
        const metaCmp = element.shadowRoot.querySelector('[data-tool-component="metadata"]');
        await metaCmp.selectObject('Order_Created__e');
        await flushPromises();
        metaCmp.shadowRoot
            .querySelector('c-sf-action-menu[data-action="metadata-actions-menu"]')
            .dispatchEvent(new CustomEvent('select', { detail: { id: 'open-events' } }));
        await flushPromises(10);
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="events"].active')).not.toBeNull();

        // Unlock Safe Mode in Production, fill sample values, and confirm Safety Modal to Publish
        element.shadowRoot.querySelector('.prod-banner-btn').click();
        await flushPromises();
        Array.from(streamer.shadowRoot.querySelectorAll('button.icon-btn'))
            .find((b) => b.textContent.includes('Fill Sample Values'))
            .click();
        await flushPromises();
        Array.from(streamer.shadowRoot.querySelectorAll('lightning-button'))
            .find((b) => b.label === 'Publish Event')
            .click();
        await flushPromises();

        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Production Event Publish');
        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(12);

        expect(publishedPayloads).toEqual([{ Order_Id__c: 'Sample Order ID' }]);
        subscribe.mockResolvedValue({});
    });

    it('supports Org Health tab (Tab 8) limits alerts badge, Command Palette jump, and typed ABORT confirmation in Production', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const abortedCalls = [];
        setupMockBridge(
            element,
            (payload) => {
                const path = payload.path || '';
                const decoded = decodeURIComponent(path);
                if (path === '/limits/') {
                    return {
                        body: {
                            DailyApiRequests: { Max: 1000, Remaining: 50 },
                            DataStorageMB: { Max: 100, Remaining: 80 }
                        }
                    };
                }
                if (path.startsWith('/query/?q=') && decoded.includes('FROM AsyncApexJob')) {
                    return {
                        body: {
                            records: [
                                {
                                    Id: '7070I0000000001AAA',
                                    JobType: 'BatchApex',
                                    Status: 'Processing',
                                    ApexClass: { Name: 'ProdCleanupBatch' },
                                    CreatedDate: '2026-11-24T01:00:00.000Z'
                                }
                            ]
                        }
                    };
                }
                if (path.startsWith('/query/?q=') && decoded.includes('FROM CronTrigger')) {
                    return { body: { records: [] } };
                }
                if (path.startsWith('/tooling/executeAnonymous/')) {
                    abortedCalls.push(decoded);
                    return { body: { compiled: true, success: true } };
                }
                return undefined;
            },
            {
                isSandbox: false,
                organizationType: 'Enterprise Edition',
                instanceName: 'NA99',
                orgName: 'Global Prod'
            }
        );
        await flushPromises(12);

        // Jump via Command Palette to Monitor Async Apex Jobs
        element.shadowRoot.querySelector('.cmd-palette-trigger').click();
        await flushPromises(10);
        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        const cmdInput = palette.shadowRoot.querySelector('.cmd-search-input');
        cmdInput.value = 'Monitor Async Apex Jobs';
        cmdInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        cmdInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises(24);

        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="health"].active')).not.toBeNull();
        const alertPill = element.shadowRoot.querySelector('button.nav-tab[data-tab="health"] .nav-alert-pill');
        expect(alertPill).not.toBeNull();
        expect(alertPill.textContent).toContain('1 critical');

        // Unlock Safe Mode in Production, click Abort -> requires typed 'ABORT'
        element.shadowRoot.querySelector('.prod-banner-btn').click();
        await flushPromises();

        const orgHealth = element.shadowRoot.querySelector('[data-tool-component="health"]');
        orgHealth.shadowRoot.querySelector('tr[data-id="7070I0000000001AAA"] button.icon-btn.danger').click();
        await flushPromises();

        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Production Job Abort');
        expect(modal.querySelector('.safety-confirm-btn').disabled).toBe(true);

        const keywordInput = modal.querySelector('.safety-keyword-input');
        keywordInput.value = 'ABORT';
        keywordInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(14);

        expect(abortedCalls).toHaveLength(1);
        expect(abortedCalls[0]).toContain("System.abortJob('7070I0000000001AAA');");
    });

    it('routes Events & CDC streaming through VF CometD bridge fallback when lightning/empApi throws onMessageCallback undefined', async () => {
        subscribe.mockRejectedValue(new Error('Invalid or missing onMessageCallback `undefined`'));

        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const { calls } = setupMockBridge(element, (payload) => {
            if (payload.path === '/sobjects/') {
                return {
                    body: {
                        sobjects: [
                            {
                                name: 'Order_Created__e',
                                label: 'Order Created',
                                custom: true,
                                createable: true,
                                queryable: false
                            }
                        ]
                    }
                };
            }
            return undefined;
        });
        await flushPromises(10);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="events"]').click();
        await flushPromises(12);

        const streamer = element.shadowRoot.querySelector('[data-tool-component="events"]');
        Array.from(streamer.shadowRoot.querySelectorAll('lightning-button'))
            .find((b) => b.label === 'Subscribe')
            .click();
        await flushPromises(12);

        const cometdCall = calls.find((c) => c.action === 'COMETD_SUBSCRIBE');
        expect(cometdCall).toBeDefined();
        expect(cometdCall.payload).toEqual({ channel: '/event/Order_Created__e', replayId: -1 });
        expect(streamer.shadowRoot.textContent).toContain('CometD Bridge Live (1 channel)');

        // Simulate VF bridge pushing a COMETD_EVENT message back to the console
        window.dispatchEvent(
            new MessageEvent('message', {
                data: {
                    source: 'ORGCOCKPIT_BRIDGE',
                    type: 'COMETD_EVENT',
                    data: {
                        channel: '/event/Order_Created__e',
                        data: {
                            event: { replayId: 888 },
                            payload: { Order_Id__c: 'ORD-POPOUT-888' }
                        }
                    }
                }
            })
        );
        await flushPromises();

        expect(streamer.shadowRoot.textContent).toContain('ORD-POPOUT-888');
        const livePill = element.shadowRoot.querySelector('button.nav-tab[data-tab="events"] .nav-live-pill');
        expect(livePill).not.toBeNull();
        expect(livePill.textContent).toContain('1 live • 1');

        subscribe.mockResolvedValue({});
    });

    it('detects Utility Bar context, expands/restores panel in-place via updatePanel, and toggles Follow Record in full screen', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        // Full Screen Tab mode (no utilityId): shows Follow Record toggle & New Window, hides Expand
        expect(element.shadowRoot.querySelector('button[data-action="expand-utility"]')).toBeNull();
        expect(element.shadowRoot.querySelector('button[data-action="toggle-follow-record"]')).not.toBeNull();

        // Utility Bar mode: shows Expand & Pop Out menu, hides Follow Record toggle
        getInfo.mockResolvedValue({ panelWidth: 920, panelHeight: 540 });
        EnclosingUtilityId.emit('util_1');
        await flushPromises();

        const expandBtn = element.shadowRoot.querySelector('button[data-action="expand-utility"]');
        expect(expandBtn).not.toBeNull();
        expect(expandBtn.textContent).toContain('Expand');
        expect(element.shadowRoot.querySelector('button[data-action="toggle-follow-record"]')).toBeNull();

        expandBtn.click();
        await flushPromises();

        expect(getInfo).toHaveBeenCalledWith('util_1');
        expect(updatePanel).toHaveBeenCalledTimes(1);
        expect(updatePanel).toHaveBeenLastCalledWith(
            'util_1',
            expect.objectContaining({
                width: expect.any(Number),
                height: expect.any(Number),
                widthTransition: expect.objectContaining({ durationMs: 220 }),
                heightTransition: expect.objectContaining({ durationMs: 220 })
            })
        );
        expect(expandBtn.textContent).toContain('Restore');

        // Restore back to exact initial panel dimensions from getInfo()
        expandBtn.click();
        await flushPromises();

        expect(updatePanel).toHaveBeenCalledTimes(2);
        expect(updatePanel).toHaveBeenLastCalledWith(
            'util_1',
            expect.objectContaining({
                width: 920,
                height: 540
            })
        );
        expect(expandBtn.textContent).toContain('Expand');
    });

    it('pops out from Utility Bar to Separate Window with full state handoff, unsubscribes active streams, minimizes utility, and handles popup blockers', async () => {
        subscribe.mockResolvedValue({ channel: '/event/Order_Created__e' });

        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        EnclosingUtilityId.emit('util_1');
        setupMockBridge(element, (payload) => {
            if (payload.path === '/sobjects/') {
                return {
                    body: {
                        sobjects: [
                            {
                                name: 'Order_Created__e',
                                label: 'Order Created',
                                custom: true,
                                createable: true,
                                queryable: false
                            }
                        ]
                    }
                };
            }
            return undefined;
        });
        await flushPromises(10);

        // Configure state across Record Inspector, SOQL, and Events
        element.recordId = '0015g00000ABCDE';
        await flushPromises(8);

        // Utility Bar defaults to collapsed rail -> click collapsed icon tab by data-tab
        element.shadowRoot.querySelector('button.nav-tab[data-tab="events"]').click();
        await flushPromises(12);
        const streamer = element.shadowRoot.querySelector('[data-tool-component="events"]');
        Array.from(streamer.shadowRoot.querySelectorAll('lightning-button'))
            .find((b) => b.label === 'Subscribe')
            .click();
        await flushPromises(10);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"]').click();
        await flushPromises(12);
        const soqlCmp = element.shadowRoot.querySelector('[data-tool-component="soql"]');
        const soqlEditor = soqlCmp.shadowRoot.querySelector('textarea.soql-editor');
        soqlEditor.value = 'SELECT Id, Name FROM Account LIMIT 5';
        soqlEditor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        // 1. Blocked popup should NOT minimize utility or unsubscribe streams
        const openSpy = jest.spyOn(window, 'open').mockReturnValue(null);
        element.shadowRoot.querySelector('button[data-action="popout-menu"]').click();
        await flushPromises();
        element.shadowRoot.querySelector('button[data-action="popout-window"]').click();
        await flushPromises();

        expect(openSpy).toHaveBeenCalledTimes(1);
        expect(minimize).not.toHaveBeenCalled();
        expect(streamer.getWorkspaceSnapshot().activeChannels).toHaveLength(1);

        // 2. Allowed popup opens synchronously with c__handoffId, unsubscribes origin streams, and minimizes
        openSpy.mockReturnValue({});
        element.shadowRoot.querySelector('button[data-action="popout-menu"]').click();
        await flushPromises();
        element.shadowRoot.querySelector('button[data-action="popout-window"]').click();
        await flushPromises(6);

        expect(openSpy).toHaveBeenCalledTimes(2);
        const openedUrl = openSpy.mock.calls[1][0];
        expect(openedUrl).toContain('c__handoffId=');
        expect(openedUrl).toContain('c__tab=soql');
        expect(openedUrl).toContain('c__recordId=0015g00000ABCDEAA5');
        expect(openedUrl).toContain('c__detached=1');
        expect(minimize).toHaveBeenCalledWith('util_1');
        expect(streamer.getWorkspaceSnapshot().activeChannels).toHaveLength(0);

        // Verify handoff payload persisted in localStorage
        const handoffKeys = [];
        for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && k.startsWith(HANDOFF_KEY_PREFIX)) handoffKeys.push(k);
        }
        expect(handoffKeys.length).toBeGreaterThanOrEqual(1);
    });

    it('blocks Same-Tab Full Screen while Data Import is running and allows NavigationMixin transition when idle', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        EnclosingUtilityId.emit('util_1');
        setupMockBridge(element, (payload) => {
            if (payload.path === '/composite/sobjects') {
                return new Promise(() => {});
            }
            return undefined;
        });
        await flushPromises(10);

        // Switch to Data Import and start an active import
        element.shadowRoot.querySelector('button.nav-tab[data-tab="import"]').click();
        await flushPromises(12);
        const importCmp = element.shadowRoot.querySelector('[data-tool-component="import"]');
        const editor = importCmp.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Name\nAcme';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises(6);

        const runBtn = Array.from(importCmp.shadowRoot.querySelectorAll('lightning-button')).find(
            (b) => b.label && b.label.startsWith('Run ')
        );
        runBtn.click();
        await flushPromises(4);
        expect(importCmp.getWorkspaceSnapshot().isRunningImport).toBe(true);

        // Attempt Same-Tab Full Screen while running -> blocked
        element.shadowRoot.querySelector('button[data-action="popout-menu"]').click();
        await flushPromises();
        element.shadowRoot.querySelector('button[data-action="popout-same-tab"]').click();
        await flushPromises();

        expect(mockNavigate).not.toHaveBeenCalled();

        // Stop import and verify Same-Tab Full Screen succeeds when idle
        importCmp.stopActiveImport();
        importCmp.restoreWorkspaceSnapshot({ importAction: 'update' });
        jest.spyOn(importCmp, 'getWorkspaceSnapshot').mockReturnValue({ isRunningImport: false });

        element.shadowRoot.querySelector('button[data-action="popout-menu"]').click();
        await flushPromises();
        element.shadowRoot.querySelector('button[data-action="popout-same-tab"]').click();
        await flushPromises();

        expect(mockNavigate).toHaveBeenCalledWith(
            expect.objectContaining({
                type: 'standard__navItemPage',
                attributes: { apiName: 'OrgCockpit' },
                state: expect.objectContaining({
                    c__tab: 'import',
                    c__handoffId: expect.stringMatching(/^h_/)
                })
            })
        );
        expect(minimize).toHaveBeenCalledWith('util_1');
    });

    it('hydrates full workspace snapshot on target tab without clobbering activeTab or unlocked Production Safe Mode', async () => {
        const token = 'h_test_hydrate_1';
        window.localStorage.setItem(
            `${HANDOFF_KEY_PREFIX}${token}`,
            JSON.stringify({
                version: 1,
                ts: Date.now(),
                activeTab: 'soql',
                quickJumpId: '0015g00000ABCDEAA5',
                isSafeMode: false,
                recordInspector: {
                    recordId: '0015g00000ABCDEAA5',
                    recordFieldSearch: 'Billing',
                    hideNullFields: true
                },
                soql: {
                    activeQueryTabId: 'qtab_2',
                    queryTabs: [
                        { id: 'qtab_1', queryText: 'SELECT Id FROM Account' },
                        { id: 'qtab_2', queryText: 'SELECT Id, Email FROM Contact LIMIT 10', useToolingApi: false }
                    ],
                    queryRowFilter: 'Acme'
                },
                metadata: {
                    selectedMetaObjectName: 'Contact',
                    metaSubTab: 'relationships'
                },
                orgHealth: {
                    activeSection: 'async',
                    autoRefreshSeconds: 15
                }
            })
        );

        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        emitPageReference({
            state: {
                c__handoffId: token,
                c__tab: 'soql',
                c__recordId: '0015g00000ABCDEAA5',
                c__detached: '1'
            },
            attributes: {}
        });
        await flushPromises();

        // Handoff token remains in storage until this tab's bridge announces ready (prevents eager Utility Bar steal)
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}${token}`)).not.toBeNull();

        // Production org where Safe Mode was explicitly unlocked prior to pop-out
        setupMockBridge(
            element,
            (payload) => {
                if (payload.path === '/sobjects/Account/0015g00000ABCDEAA5') {
                    return { body: { Id: '0015g00000ABCDEAA5', Name: 'Acme' } };
                }
                return undefined;
            },
            { isSandbox: false, organizationType: 'Enterprise Edition', orgName: 'Global Prod' }
        );
        await flushPromises(14);

        // One-shot consumption deleted the localStorage token once hydrated
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}${token}`)).toBeNull();

        // Active tab stayed 'soql' (not clobbered by c__recordId) and Safe Mode stayed OFF (false)
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"].active')).not.toBeNull();
        expect(element.shadowRoot.querySelector('.safe-mode-trigger').textContent).toContain('Safe Mode: OFF');

        const soqlCmp = element.shadowRoot.querySelector('[data-tool-component="soql"]');
        const soqlSnap = soqlCmp.getWorkspaceSnapshot();
        expect(soqlSnap.activeQueryTabId).toBe('qtab_2');
        expect(soqlSnap.queryTabs).toHaveLength(2);
        expect(soqlSnap.queryTabs[1].queryText).toBe('SELECT Id, Email FROM Contact LIMIT 10');
        expect(soqlSnap.queryRowFilter).toBe('Acme');

        // Unvisited tools stay lazy until opened, then hydrate their carried-over snapshots
        expect(element.shadowRoot.querySelector('[data-tool-component="metadata"]')).toBeNull();
        element.shadowRoot.querySelector('button.nav-tab[data-tab="record"]').click();
        await flushPromises(12);
        const inspectorSnap = element.shadowRoot.querySelector('[data-tool-component="record"]').getWorkspaceSnapshot();
        expect(inspectorSnap.recordFieldSearch).toBe('Billing');
        expect(inspectorSnap.hideNullFields).toBe(true);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="metadata"]').click();
        await flushPromises(12);
        const metaSnap = element.shadowRoot.querySelector('[data-tool-component="metadata"]').getWorkspaceSnapshot();
        expect(metaSnap.selectedMetaObjectName).toBe('Contact');
        expect(metaSnap.metaSubTab).toBe('relationships');
    });

    it('supports Follow Active Record cross-window live sync when enabled and ignores updates when disabled', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const queriedIds = [];
        setupMockBridge(element, (payload) => {
            if (payload.path.startsWith('/sobjects/Account/')) {
                queriedIds.push(payload.path);
                return { body: { Id: '0015g00000ABCDEAA5', Name: 'Synced Account' } };
            }
            return undefined;
        });
        await flushPromises(10);

        const followBtn = element.shadowRoot.querySelector('button[data-action="toggle-follow-record"]');
        expect(followBtn).not.toBeNull();
        expect(followBtn.textContent).toContain('Follow Record: OFF');

        // Broadcast while OFF -> ignored
        const storageKey = `${LIVE_RECORD_KEY_PREFIX}00D0I0000000001AAA`;
        window.dispatchEvent(
            new StorageEvent('storage', {
                key: storageKey,
                newValue: JSON.stringify({
                    recordId: '0015g00000ABCDEAA5',
                    objectApiName: 'Account',
                    sourceInstanceId: 'other_utility_bar',
                    ts: Date.now()
                })
            })
        );
        await flushPromises(8);
        expect(queriedIds).toHaveLength(0);

        // Turn Follow ON -> incoming storage event triggers Record Inspector update
        followBtn.click();
        await flushPromises();
        expect(followBtn.textContent).toContain('Follow Record: ON');

        window.dispatchEvent(
            new StorageEvent('storage', {
                key: storageKey,
                newValue: JSON.stringify({
                    recordId: '0015g00000ABCDEAA5',
                    objectApiName: 'Account',
                    sourceInstanceId: 'other_utility_bar',
                    ts: Date.now()
                })
            })
        );
        await flushPromises(10);

        expect(queriedIds).toContain('/sobjects/Account/0015g00000ABCDEAA5');
        const inspectorEl = element.shadowRoot.querySelector('[data-tool-component="record"]');
        const inspectorInput = inspectorEl.shadowRoot.querySelector('lightning-input');
        expect(inspectorInput.value).toBe('0015g00000ABCDEAA5');

        // Also supports LWS-prefixed storage event keys (LSKey[c]...) and VF bridge LIVE_RECORD_SYNC relay
        window.dispatchEvent(
            new StorageEvent('storage', {
                key: `LSKey[c]${storageKey}`,
                newValue: JSON.stringify({
                    recordId: '0015g00000XYZABAAA',
                    objectApiName: 'Account',
                    sourceInstanceId: 'other_utility_bar',
                    orgId: '00D0I0000000001AAA',
                    ts: Date.now() + 10
                })
            })
        );
        await flushPromises(10);
        expect(queriedIds).toContain('/sobjects/Account/0015g00000XYZABAAA');

        const iframeSrc = element.shadowRoot.querySelector('iframe.bridge-iframe').getAttribute('src') || '';
        const bMatch = /[?&]bridgeId=([^&]+)/.exec(iframeSrc);
        const bridgeId = bMatch ? decodeURIComponent(bMatch[1]) : '';
        window.dispatchEvent(
            new MessageEvent('message', {
                data: {
                    source: 'ORGCOCKPIT_BRIDGE',
                    bridgeId,
                    type: 'LIVE_RECORD_SYNC',
                    data: {
                        recordId: '0015g00000MNPQRAAA',
                        objectApiName: 'Account',
                        sourceInstanceId: 'other_utility_bar',
                        orgId: '00D0I0000000001AAA',
                        ts: Date.now() + 20
                    }
                }
            })
        );
        await flushPromises(10);
        expect(queriedIds).toContain('/sobjects/Account/0015g00000MNPQRAAA');
    });

    it('ignores foreign bridgeId BRIDGE_READY messages and prevents eager Utility Bar from stealing Data Import handoff', async () => {
        const token = 'h_import_handoff_1';
        window.localStorage.setItem(
            `${HANDOFF_KEY_PREFIX}${token}`,
            JSON.stringify({
                version: 1,
                ts: Date.now(),
                activeTab: 'import',
                isSafeMode: false,
                dataImport: {
                    importAction: 'insert',
                    importObjectName: 'Account',
                    importRawText: 'CompanyName,CustomSrc\nAcme,Technology',
                    columnMappings: [
                        {
                            sourceColumn: 'CompanyName',
                            targetField: 'Name',
                            isVirtual: false,
                            valueMode: 'source',
                            overrideValue: ''
                        },
                        {
                            sourceColumn: 'CustomSrc',
                            targetField: 'Industry',
                            isVirtual: false,
                            valueMode: 'fixed',
                            overrideValue: 'Energy'
                        }
                    ]
                }
            })
        );

        // 1. Eager Utility Bar instance mounted in the same new tab receives CurrentPageReference
        const utilElement = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(utilElement);
        await flushPromises();
        EnclosingUtilityId.emit('util_1');
        emitPageReference({
            state: { c__handoffId: token, c__tab: 'import', c__detached: '1' },
            attributes: {}
        });
        await flushPromises();
        setupMockBridge(utilElement);
        await flushPromises(8);

        // Utility Bar must NOT consume/delete the handoff token or switch to 'import'
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}${token}`)).not.toBeNull();
        expect(utilElement.shadowRoot.querySelector('button.nav-tab[data-tab="record"].active')).not.toBeNull();
        document.body.removeChild(utilElement);

        // 2. Full Screen Tab instance opens in the same window
        EnclosingUtilityId.emit(null);
        const tabElement = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(tabElement);
        await flushPromises();

        emitPageReference({
            state: { c__handoffId: token, c__tab: 'import', c__detached: '1' },
            attributes: {}
        });
        await flushPromises();

        // Foreign BRIDGE_READY from another bridgeId must NOT flip bridgeReady = true prematurely
        window.dispatchEvent(
            new MessageEvent('message', {
                data: {
                    source: 'ORGCOCKPIT_BRIDGE',
                    bridgeId: 'foreign_utility_bridge_id',
                    type: 'BRIDGE_READY',
                    data: { orgId: '00D0I0000000001AAA' }
                }
            })
        );
        await flushPromises();
        expect(tabElement.shadowRoot.textContent).toContain('Connecting Bridge...');

        // Now Full Screen Tab's own bridge announces ready
        const { calls } = setupMockBridge(tabElement);
        await flushPromises(16);

        // Handoff token consumed once by the real tab
        expect(window.localStorage.getItem(`${HANDOFF_KEY_PREFIX}${token}`)).toBeNull();
        expect(tabElement.shadowRoot.querySelector('button.nav-tab[data-tab="import"].active')).not.toBeNull();

        const describeCalls = calls.filter((c) => c.payload && c.payload.path === '/sobjects/Account/describe');
        expect(describeCalls).toHaveLength(1);

        const importCmp = tabElement.shadowRoot.querySelector('[data-tool-component="import"]');
        const restoredSnap = importCmp.getWorkspaceSnapshot();
        expect(restoredSnap.importObjectName).toBe('Account');
        expect(restoredSnap.columnMappings).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ sourceColumn: 'CompanyName', targetField: 'Name' }),
                expect.objectContaining({
                    sourceColumn: 'CustomSrc',
                    targetField: 'Industry',
                    valueMode: 'fixed',
                    overrideValue: 'Energy'
                })
            ])
        );
    });

    it('executes live Parameterized Search from the Global Search bar and opens selected record in Record Inspector', async () => {
        jest.useFakeTimers();
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const searchPayloads = [];
        const inspectedPaths = [];
        setupMockBridge(element, (payload) => {
            if (payload.path === '/parameterizedSearch/') {
                searchPayloads.push(payload.body);
                return {
                    body: {
                        searchRecords: [
                            {
                                attributes: { type: 'Account' },
                                Id: '0015g00000ABCDEAA5',
                                Name: 'Burlington Textiles Corp',
                                Type: 'Customer - Direct'
                            }
                        ]
                    }
                };
            }
            if (payload.path.startsWith('/sobjects/Account/0015g00000ABCDEAA5')) {
                inspectedPaths.push(payload.path);
                return { body: { Id: '0015g00000ABCDEAA5', Name: 'Burlington Textiles Corp' } };
            }
            return undefined;
        });
        await flushPromises(10);

        element.shadowRoot.querySelector('button.header-global-search').click();
        await flushPromises(10);

        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        expect(palette).not.toBeNull();
        const input = palette.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'Burlington';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        jest.advanceTimersByTime(260);
        await flushPromises(10);
        jest.useRealTimers();

        expect(searchPayloads).toHaveLength(1);
        expect(searchPayloads[0].q).toBe('Burlington');
        expect(palette.shadowRoot.textContent).toContain('Burlington Textiles Corp');

        const recBtn = Array.from(palette.shadowRoot.querySelectorAll('.cmd-item')).find((btn) =>
            btn.textContent.includes('Burlington Textiles Corp')
        );
        expect(recBtn).toBeDefined();
        recBtn.click();
        await flushPromises(10);

        expect(element.shadowRoot.querySelector('[data-tool-component="command-palette"]')).toBeNull();
        expect(inspectedPaths).toContain('/sobjects/Account/0015g00000ABCDEAA5');
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="record"].active')).not.toBeNull();
    });

    it('updates Lightning Console tab label and icon only for standalone OrgCockpit tab', async () => {
        // 1. Standalone Console tab -> labels tab as OrgCockpit
        const tabElement = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(tabElement);
        await flushPromises();

        IsConsoleNavigation.emit(true);
        EnclosingTabId.emit('ctab_dev_tools');
        await flushPromises();

        expect(setTabLabel).toHaveBeenCalledWith('ctab_dev_tools', 'OrgCockpit');
        expect(setTabIcon).toHaveBeenCalledWith('ctab_dev_tools', 'utility:setup_assistant_guide', {
            iconAlt: 'OrgCockpit'
        });

        setTabLabel.mockClear();
        setTabIcon.mockClear();
        document.body.removeChild(tabElement);

        // 2. Utility Bar instance on a Console record tab -> must NOT overwrite the record tab label
        EnclosingTabId.emit(null);
        const utilElement = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(utilElement);
        await flushPromises();

        EnclosingUtilityId.emit('util_1');
        IsConsoleNavigation.emit(true);
        EnclosingTabId.emit('ctab_account_1');
        await flushPromises();

        expect(setTabLabel).not.toHaveBeenCalled();
        expect(setTabIcon).not.toHaveBeenCalled();
    });

    it('supports Dark Mode toggle, localStorage persistence, cross-window sync, and Command Palette toggle', async () => {
        window.localStorage.setItem(THEME_PREF_KEY, 'dark');
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const shell = element.shadowRoot.querySelector('.devtools-shell');
        expect(shell.classList.contains('theme-dark')).toBe(true);

        const themeBtn = element.shadowRoot.querySelector('button[data-action="toggle-theme"]');
        expect(themeBtn).not.toBeNull();
        expect(themeBtn.textContent).toContain('Light');

        // Toggle back to Light
        themeBtn.click();
        await flushPromises();
        expect(shell.classList.contains('theme-dark')).toBe(false);
        expect(window.localStorage.getItem(THEME_PREF_KEY)).toBe('light');

        // Cross-window storage event flips back to Dark
        window.dispatchEvent(new StorageEvent('storage', { key: THEME_PREF_KEY, newValue: 'dark' }));
        await flushPromises();
        expect(shell.classList.contains('theme-dark')).toBe(true);

        // Command Palette toggle-theme switches back to Light
        element.shadowRoot.querySelector('button.header-global-search').click();
        await flushPromises(10);
        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        palette.dispatchEvent(new CustomEvent('executecommand', { detail: { type: 'toggle-theme' } }));
        await flushPromises();
        expect(shell.classList.contains('theme-dark')).toBe(false);
        expect(window.localStorage.getItem(THEME_PREF_KEY)).toBe('light');
    });

    it('connects cleanly when LWS blocks window storage event listener and syncs theme on focus', async () => {
        const originalAddEventListener = window.addEventListener;
        const originalRemoveEventListener = window.removeEventListener;
        const addSpy = jest.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
            if (type === 'storage') {
                throw new Error("Lightning Web Security: Cannot add 'storage' event listener to Window object.");
            }
            return originalAddEventListener.call(window, type, listener, options);
        });
        const removeSpy = jest.spyOn(window, 'removeEventListener').mockImplementation((type, listener, options) => {
            return originalRemoveEventListener.call(window, type, listener, options);
        });

        try {
            const element = createElement('c-org-cockpit-console', {
                is: OrgCockpitConsole
            });
            document.body.appendChild(element);
            await flushPromises();

            const shell = element.shadowRoot.querySelector('.devtools-shell');
            expect(shell).not.toBeNull();
            expect(shell.classList.contains('theme-dark')).toBe(false);

            // Under LWS, theme sync still updates when the window regains focus
            window.localStorage.setItem(THEME_PREF_KEY, 'dark');
            window.dispatchEvent(new CustomEvent('focus'));
            await flushPromises();
            expect(shell.classList.contains('theme-dark')).toBe(true);

            // Disconnecting should not attempt to remove an unregistered 'storage' listener
            document.body.removeChild(element);
            await flushPromises();
            const removedStorageCalls = removeSpy.mock.calls.filter(([type]) => type === 'storage');
            expect(removedStorageCalls).toHaveLength(0);
        } finally {
            addSpy.mockRestore();
            removeSpy.mockRestore();
        }
    });

    it('highlights Utility Bar via updateUtility on stream error, watched job failure, and ApexLog exception, and jumps/dismisses cleanly', async () => {
        let logPollCount = 0;
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        EnclosingUtilityId.emit('util_telemetry_1');
        setupMockBridge(element, (payload) => {
            const path = payload.path || '';
            if (path.startsWith('/tooling/query/?q=') && decodeURIComponent(path).includes('FROM ApexLog')) {
                logPollCount++;
                if (logPollCount === 1) {
                    return {
                        body: {
                            records: [
                                {
                                    Id: '07L000000000001AAA',
                                    LogUserId: '0050I00000ADMINAAA',
                                    Operation: 'Apex',
                                    Status: 'Success',
                                    StartTime: '2026-12-01T10:00:00.000Z'
                                }
                            ]
                        }
                    };
                }
                return {
                    body: {
                        records: [
                            {
                                Id: '07L000000000002AAA',
                                LogUserId: '0050I00000ADMINAAA',
                                Operation: 'OrderTrigger',
                                Status: 'System.NullPointerException: Attempt to de-reference a null object',
                                StartTime: '2026-12-01T10:01:00.000Z'
                            }
                        ]
                    }
                };
            }
            if (path === '/tooling/sobjects/ApexLog/07L000000000002AAA/Body') {
                return { body: '55.0 APEX_CODE,DEBUG\nFATAL_ERROR|System.NullPointerException' };
            }
            return undefined;
        });
        await flushPromises(8);

        // 1. Stream error updates Utility Bar (open Events & CDC lazily first)
        element.shadowRoot.querySelector('button.nav-tab[data-tab="events"]').click();
        await flushPromises(12);
        const streamer = element.shadowRoot.querySelector('[data-tool-component="events"]');
        streamer.dispatchEvent(
            new CustomEvent('streamerror', {
                detail: { message: 'Handshake timeout', channel: '/event/Order__e', source: 'emp' }
            })
        );
        await flushPromises();

        expect(updateUtility).toHaveBeenLastCalledWith('util_telemetry_1', {
            label: 'OrgCockpit • Stream Error',
            icon: 'setup_assistant_guide',
            iconVariant: 'error',
            highlighted: true
        });

        // 2. Watched async job failure adds second alert (open Org Health lazily first)
        element.shadowRoot.querySelector('button.nav-tab[data-tab="health"]').click();
        await flushPromises(12);
        const orgHealth = element.shadowRoot.querySelector('[data-tool-component="health"]');
        orgHealth.dispatchEvent(
            new CustomEvent('watchedjobfailed', {
                detail: {
                    jobId: '7070I0000000009AAA',
                    jobType: 'BatchApex',
                    className: 'BillingBatch',
                    status: 'Failed',
                    extendedStatus: 'Too many DML statements'
                }
            })
        );
        await flushPromises();

        expect(updateUtility).toHaveBeenLastCalledWith('util_telemetry_1', {
            label: 'OrgCockpit (2 Alerts)',
            icon: 'setup_assistant_guide',
            iconVariant: 'error',
            highlighted: true
        });

        // 3. First checkMyExceptionLogs seeds baseline; second detects unhandled exception
        await element.checkMyExceptionLogs();
        expect(element.shadowRoot.querySelector('.telemetry-alert-banner').textContent).toContain('2 ALERT');

        await element.checkMyExceptionLogs();
        await flushPromises();

        expect(updateUtility).toHaveBeenLastCalledWith('util_telemetry_1', {
            label: 'OrgCockpit (3 Alerts)',
            icon: 'setup_assistant_guide',
            iconVariant: 'error',
            highlighted: true
        });
        expect(element.shadowRoot.querySelector('.telemetry-alert-banner').textContent).toContain(
            'Unhandled Apex Exception'
        );

        // Clicking Open Log jumps to Logs tab, loads the ApexLog body, and pops the alert
        element.shadowRoot.querySelector('button[data-action="open-telemetry-alert"]').click();
        await flushPromises(8);
        expect(element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"].active')).not.toBeNull();
        expect(updateUtility).toHaveBeenLastCalledWith('util_telemetry_1', {
            label: 'OrgCockpit (2 Alerts)',
            icon: 'setup_assistant_guide',
            iconVariant: 'error',
            highlighted: true
        });

        // Dismiss All clears remaining alerts and resets Utility Bar highlight
        element.shadowRoot.querySelector('button[data-action="dismiss-telemetry-alerts"]').click();
        await flushPromises();
        expect(element.shadowRoot.querySelector('.telemetry-alert-banner')).toBeNull();
        expect(updateUtility).toHaveBeenLastCalledWith('util_telemetry_1', {
            label: 'OrgCockpit',
            icon: 'setup_assistant_guide',
            iconVariant: '',
            highlighted: false
        });
    });

    it('opens Console Subtabs with parentTabId resolution, refreshes matching tabs on recordsmodified, and launches Diff Console Tabs', async () => {
        getFocusedTabInfo.mockResolvedValue({
            tabId: 'ctab_sub_9',
            parentTabId: 'ctab_primary_1',
            isSubtab: true
        });
        getAllTabInfo.mockResolvedValue([
            {
                tabId: 'ctab_primary_1',
                title: 'Acme West',
                recordId: '0015g00000TAB01AA1',
                objectApiName: 'Account',
                focused: true,
                subtabs: [
                    {
                        tabId: 'ctab_sub_2',
                        parentTabId: 'ctab_primary_1',
                        isSubtab: true,
                        title: 'Acme East',
                        recordId: '0015g00000TAB02AA2',
                        objectApiName: 'Account',
                        focused: false
                    }
                ]
            }
        ]);

        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();
        IsConsoleNavigation.emit(true);

        setupMockBridge(element, (payload) => {
            const path = payload.path || '';
            if (path.includes('0015g00000TAB01AA1')) {
                return { body: { Id: '0015g00000TAB01AA1', Name: 'Acme West', Industry: 'Tech' } };
            }
            if (path.includes('0015g00000TAB02AA2')) {
                return { body: { Id: '0015g00000TAB02AA2', Name: 'Acme East', Industry: 'Energy' } };
            }
            return undefined;
        });
        await flushPromises(8);

        // 1. Inspector opensubtab uses resolved primary parentTabId when focused tab is a subtab
        const inspector = element.shadowRoot.querySelector('[data-tool-component="record"]');
        inspector.dispatchEvent(
            new CustomEvent('opensubtab', {
                detail: { recordId: '0015g00000TAB02AA2', label: 'Acme East' }
            })
        );
        await flushPromises();
        expect(openSubtab).toHaveBeenCalledWith('ctab_primary_1', {
            recordId: '0015g00000TAB02AA2',
            focus: true,
            label: 'Acme East'
        });

        // 2. recordsmodified refreshes matching Console tabs via refreshTab
        inspector.dispatchEvent(
            new CustomEvent('recordsmodified', {
                detail: {
                    recordIds: ['0015g00000TAB02AA2'],
                    objectName: 'Account',
                    action: 'update',
                    source: 'inspector'
                }
            })
        );
        await flushPromises();
        expect(refreshTab).toHaveBeenCalledWith('ctab_sub_2', { includeAllSubtabs: false });

        // 3. Command Palette diff-console-tabs opens Diff workbench populated with open Console tabs
        element.shadowRoot.querySelector('button.header-global-search').click();
        await flushPromises(10);
        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        palette.dispatchEvent(new CustomEvent('executecommand', { detail: { type: 'diff-console-tabs' } }));
        await flushPromises(14);

        expect(inspector.shadowRoot.querySelector('.diff-panel-card')).not.toBeNull();
        expect(inspector.shadowRoot.textContent).toContain('2 open record tab(s)');
        expect(inspector.shadowRoot.textContent).toContain('Acme West');
        expect(inspector.shadowRoot.textContent).toContain('Acme East');

        // 4. Outside Console navigation, opensubtab falls back to NavigationMixin
        IsConsoleNavigation.emit(false);
        await flushPromises();
        inspector.dispatchEvent(
            new CustomEvent('opensubtab', {
                detail: { recordId: '0015g00000TAB01AA1' }
            })
        );
        await flushPromises();
        expect(mockNavigate).toHaveBeenCalledWith({
            type: 'standard__recordPage',
            attributes: {
                recordId: '0015g00000TAB01AA1',
                actionName: 'view'
            }
        });
    });

    it('lazily mounts only the active tool on startup and defers /sobjects/ catalog fetch until needed', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(10);

        const { calls } = setupMockBridge(element);
        await flushPromises(10);

        // Only Record Inspector mounts on initial load
        expect(element.shadowRoot.querySelector('[data-tool-component="record"]')).not.toBeNull();
        ['soql', 'import', 'metadata', 'logs', 'events', 'health', 'users', 'command-palette'].forEach((id) => {
            expect(element.shadowRoot.querySelector(`[data-tool-component="${id}"]`)).toBeNull();
        });

        // No eager /sobjects/ or Account/describe calls on Record Inspector startup
        const sobjectCalls = calls.filter((c) => c.payload && c.payload.path === '/sobjects/');
        const describeCalls = calls.filter((c) => c.payload && c.payload.path === '/sobjects/Account/describe');
        expect(sobjectCalls).toHaveLength(0);
        expect(describeCalls).toHaveLength(0);

        // Opening SOQL lazily mounts SOQL workspace and fetches /sobjects/ once
        element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"]').click();
        await flushPromises(12);
        expect(element.shadowRoot.querySelector('[data-tool-component="soql"]')).not.toBeNull();
        const sobjectCallsAfterSoql = calls.filter((c) => c.payload && c.payload.path === '/sobjects/');
        expect(sobjectCallsAfterSoql).toHaveLength(1);
    });

    it('preserves keep-alive tool state across switches and queues cross-tool actions for unmounted tools', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(10);
        setupMockBridge(element);
        await flushPromises(10);

        // Record Inspector triggers openquery while SOQL is unmounted -> loads SOQL and runs queued openQuery()
        const inspector = element.shadowRoot.querySelector('[data-tool-component="record"]');
        inspector.dispatchEvent(
            new CustomEvent('openquery', { detail: { query: 'SELECT Id, Name FROM Contact LIMIT 7' } })
        );
        await flushPromises(12);

        const soqlCmp = element.shadowRoot.querySelector('[data-tool-component="soql"]');
        expect(soqlCmp).not.toBeNull();
        const initialSnap = soqlCmp.getWorkspaceSnapshot();
        const activeTabBefore = initialSnap.queryTabs.find((t) => t.id === initialSnap.activeQueryTabId);
        expect(activeTabBefore.queryText).toBe('SELECT Id, Name FROM Contact LIMIT 7');

        // Edit SOQL text, switch away to Record Inspector, and switch back -> state is preserved
        const soqlEditor = soqlCmp.shadowRoot.querySelector('textarea.soql-editor');
        soqlEditor.value = 'SELECT Id FROM Opportunity LIMIT 3';
        soqlEditor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        element.shadowRoot.querySelector('button.nav-tab[data-tab="record"]').click();
        await flushPromises();
        element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"]').click();
        await flushPromises();
        const afterSnap = soqlCmp.getWorkspaceSnapshot();
        const activeTabAfter = afterSnap.queryTabs.find((t) => t.id === afterSnap.activeQueryTabId);
        expect(activeTabAfter.queryText).toBe('SELECT Id FROM Opportunity LIMIT 3');
    });

    it('supports collapsible left rail, Ctrl+B shortcut, Utility Bar default collapse, and pinned tool persistence', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        // Standalone starts expanded
        const rail = element.shadowRoot.querySelector('aside.workspace-rail');
        expect(rail.classList.contains('expanded')).toBe(true);
        expect(element.shadowRoot.querySelectorAll('.rail-pinned-btn').length).toBe(3);

        // Pin Events & CDC and verify persistence in localStorage
        const pinEventsBtn = element.shadowRoot.querySelector('button[data-action="toggle-pin"][data-tool="events"]');
        expect(pinEventsBtn).not.toBeNull();
        pinEventsBtn.click();
        await flushPromises();
        expect(JSON.parse(window.localStorage.getItem(PINNED_TOOLS_PREF_KEY))).toContain('events');
        expect(element.shadowRoot.querySelectorAll('.rail-pinned-btn').length).toBe(4);

        // Collapse via Ctrl+B and verify persistence
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }));
        await flushPromises();
        expect(rail.classList.contains('collapsed')).toBe(true);
        expect(window.localStorage.getItem(RAIL_COLLAPSED_PREF_KEY)).toBe('true');

        // Expand via header toggle button
        element.shadowRoot.querySelector('button[data-action="toggle-rail"]').click();
        await flushPromises();
        expect(rail.classList.contains('expanded')).toBe(true);
        expect(window.localStorage.getItem(RAIL_COLLAPSED_PREF_KEY)).toBe('false');

        // Fresh Utility Bar instance with no saved pref defaults to collapsed rail
        window.localStorage.removeItem(RAIL_COLLAPSED_PREF_KEY);
        const utilEl = createElement('c-org-cockpit-console', { is: OrgCockpitConsole });
        document.body.appendChild(utilEl);
        await flushPromises();
        EnclosingUtilityId.emit('util_rail_default');
        await flushPromises();
        expect(utilEl.shadowRoot.querySelector('aside.workspace-rail').classList.contains('collapsed')).toBe(true);
    });

    it('consolidates Bridge, API version, Username, and Profile into the Org & Connection header popover', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        setupMockBridge(element, null, { apiVersion: '66.0', orgName: 'Acme Dev' });
        await flushPromises(10);

        const trigger = element.shadowRoot.querySelector('button[data-action="org-status-menu"]');
        expect(trigger).not.toBeNull();
        expect(trigger.textContent).toContain('dev@example.com');
        expect(element.shadowRoot.querySelector('.org-status-popover')).toBeNull();

        // Header utility buttons use compact icon-only presentation with accessible labels & theme SVG
        expect(element.shadowRoot.querySelectorAll('.header-badges .header-icon-btn').length).toBeGreaterThanOrEqual(4);
        expect(
            element.shadowRoot.querySelector('button[data-action="toggle-theme"] svg.header-theme-svg')
        ).not.toBeNull();

        trigger.click();
        await flushPromises();
        const popover = element.shadowRoot.querySelector('.org-status-popover');
        expect(popover).not.toBeNull();
        expect(popover.textContent).toContain('REST & UI API Active');
        expect(popover.textContent).toContain('Salesforce API 66.0');
        expect(popover.textContent).toContain('Acme Dev');
        expect(popover.textContent).toContain('00D0I0000000001AAA');

        const copyOrgIcon = popover.querySelector('button[data-action="copy-org-id"] lightning-icon');
        const copyUserIcon = popover.querySelector('button[data-action="copy-username"] lightning-icon');
        expect(copyOrgIcon).not.toBeNull();
        expect(copyOrgIcon.iconName).toBe('utility:copy');
        expect(copyUserIcon).not.toBeNull();
        expect(copyUserIcon.iconName).toBe('utility:copy');

        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await flushPromises();
        expect(element.shadowRoot.querySelector('.org-status-popover')).toBeNull();
    });

    it('lazily mounts static tool components on first visit and preserves them across tab switches', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);
        setupMockBridge(element);
        await flushPromises(8);

        expect(element.shadowRoot.querySelector('[data-tool-component="record"]')).not.toBeNull();
        expect(element.shadowRoot.querySelector('[data-tool-component="health"]')).toBeNull();

        element.shadowRoot.querySelector('button.nav-tab[data-tab="health"]').click();
        await flushPromises(8);
        expect(element.shadowRoot.querySelector('[data-tool-component="health"]')).not.toBeNull();

        element.shadowRoot.querySelector('button.nav-tab[data-tab="record"]').click();
        await flushPromises(8);
        expect(element.shadowRoot.querySelector('[data-tool-component="health"]')).not.toBeNull();
    });

    it('handles simulate_dry_run confirmation modal in Production and opens captured log in Debug Logs tab', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);
        setupMockBridge(element, null, {
            isSandbox: false,
            organizationType: 'Enterprise Edition',
            instanceName: 'NA99'
        });
        await flushPromises(10);

        const recordCmp = element.shadowRoot.querySelector('[data-tool-component="record"]');

        // Production org shows non-transactional side-effect confirmation modal for simulate_dry_run
        const confirmPromise = recordCmp.confirmWriteFn({
            operationType: 'simulate_dry_run',
            objectName: 'Account',
            recordCount: 1,
            recordId: '0015g00000ABCDEAA5'
        });
        await flushPromises();
        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Production Dry-Run Simulation');
        expect(modal.textContent).toContain('Publish-Immediately');
        modal.querySelector('.safety-confirm-btn').click();
        await expect(confirmPromise).resolves.toBe(true);

        // Open captured log event switches to logs tab with rawLogBody loaded
        recordCmp.dispatchEvent(
            new CustomEvent('openlog', {
                detail: {
                    logId: '07L000000000001AAA',
                    rawBody:
                        '66.0 APEX_CODE,FINEST\n10:00:00.001 (1000000)|EXECUTION_STARTED\n10:00:00.002 (2000000)|EXECUTION_FINISHED',
                    title: 'Dry-Run UPDATE • Account'
                }
            })
        );
        await flushPromises(10);
        const logsCmp = element.shadowRoot.querySelector('[data-tool-component="logs"]');
        expect(logsCmp).not.toBeNull();
        expect(logsCmp.rawLogBody).toContain('EXECUTION_STARTED');
    });

    it('includes searchable custom objects (__c) and in=ALL in Command Palette parameterizedSearch', async () => {
        jest.useFakeTimers();
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises();

        const searchPayloads = [];
        setupMockBridge(element, (payload) => {
            if (payload.path === '/sobjects/') {
                return {
                    body: {
                        sobjects: [
                            {
                                name: 'Account',
                                label: 'Account',
                                keyPrefix: '001',
                                custom: false,
                                queryable: true,
                                searchable: true
                            },
                            {
                                name: 'Demo_Order__c',
                                label: 'Demo Order',
                                keyPrefix: 'a02',
                                custom: true,
                                queryable: true,
                                searchable: true
                            }
                        ]
                    }
                };
            }
            if (payload.path === '/parameterizedSearch/') {
                searchPayloads.push(payload.body);
                return {
                    body: {
                        searchRecords: [
                            {
                                attributes: { type: 'Demo_Order__c' },
                                Id: 'a02C100000BMuYgIAL',
                                Name: 'ORD-00001'
                            }
                        ]
                    }
                };
            }
            return undefined;
        });
        await flushPromises(10);

        element.shadowRoot.querySelector('button.header-global-search').click();
        await flushPromises(10);

        const palette = element.shadowRoot.querySelector('[data-tool-component="command-palette"]');
        const input = palette.shadowRoot.querySelector('.cmd-search-input');
        input.value = 'EXT-ORD';
        input.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        jest.advanceTimersByTime(260);
        await flushPromises(10);
        jest.useRealTimers();

        expect(searchPayloads).toHaveLength(1);
        expect(searchPayloads[0].in).toBe('ALL');
        expect(searchPayloads[0].sobjects).toEqual(
            expect.arrayContaining([{ name: 'Demo_Order__c', fields: ['Id', 'Name'] }])
        );
        expect(palette.shadowRoot.textContent).toContain('ORD-00001');
    });

    it('keeps Debug Logs and Users panes mounted with hidden attribute across tab switches and provides pre-indexed catalog callback', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        setupMockBridge(element, (payload) => {
            if (payload.path === '/sobjects/') {
                return {
                    body: {
                        sobjects: [
                            { name: 'Account', label: 'Account', keyPrefix: '001', custom: false, queryable: true },
                            { name: 'Contact', label: 'Contact', keyPrefix: '003', custom: false, queryable: true }
                        ]
                    }
                };
            }
            return undefined;
        });
        await flushPromises(10);

        // Initially logs and users panes are not mounted
        expect(element.shadowRoot.querySelector('[data-tool-component="logs"]')).toBeNull();
        expect(element.shadowRoot.querySelector('[data-tool-component="users"]')).toBeNull();

        // Visit Logs, then Users, then SOQL
        element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"]').click();
        await flushPromises(10);
        const logsCmp = element.shadowRoot.querySelector('[data-tool-component="logs"]');
        expect(logsCmp).not.toBeNull();
        expect(logsCmp.isActiveTab).toBe(true);
        const logsPane = logsCmp.closest('.tab-pane');
        expect(logsPane.hasAttribute('hidden')).toBe(false);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="users"]').click();
        await flushPromises(10);
        const usersCmp = element.shadowRoot.querySelector('[data-tool-component="users"]');
        expect(usersCmp).not.toBeNull();
        expect(logsPane.hasAttribute('hidden')).toBe(true);
        expect(logsCmp.isActiveTab).toBe(false);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="soql"]').click();
        await flushPromises(10);

        // Logs and Users remain mounted in the DOM (hidden) and SOQL receives pre-indexed catalog callback
        expect(element.shadowRoot.querySelector('[data-tool-component="logs"]')).toBe(logsCmp);
        expect(element.shadowRoot.querySelector('[data-tool-component="users"]')).toBe(usersCmp);
        expect(usersCmp.closest('.tab-pane').hasAttribute('hidden')).toBe(true);

        const soqlCmp = element.shadowRoot.querySelector('[data-tool-component="soql"]');
        expect(soqlCmp).not.toBeNull();
        expect(typeof soqlCmp.getObjectsCatalogFn).toBe('function');
        const catalog = soqlCmp.getObjectsCatalogFn();
        expect(catalog).toHaveLength(2);
        expect(catalog[0]._nameLower).toBe('account');
        expect(catalog[0]._prefixLower).toBe('001');
    });

    it('deletes all Debug Logs via confirmation modal, clears active org log visualiser, and enforces Production DELETE & Safe Mode guardrails', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        let logsDeleted = false;
        const deleteRequests = [];

        setupMockBridge(element, (payload) => {
            const path = payload.path || '';
            const method = (payload.method || 'GET').toUpperCase();
            if (path.startsWith('/tooling/query/?q=') && decodeURIComponent(path).includes('FROM ApexLog')) {
                if (logsDeleted) {
                    return { body: { done: true, records: [] } };
                }
                const decoded = decodeURIComponent(path);
                if (decoded.includes('SELECT Id FROM ApexLog')) {
                    return {
                        body: {
                            done: true,
                            records: [{ Id: '07L000000000001AAA' }, { Id: '07L000000000002AAA' }]
                        }
                    };
                }
                return {
                    body: {
                        done: true,
                        records: [
                            {
                                Id: '07L000000000001AAA',
                                Operation: 'ApexTrigger',
                                Status: 'Success',
                                LogUser: { Name: 'Admin User' },
                                LogLength: 2048,
                                StartTime: '2026-12-09T10:00:00.000Z'
                            },
                            {
                                Id: '07L000000000002AAA',
                                Operation: 'ExecuteAnonymous',
                                Status: 'Success',
                                LogUser: { Name: 'Admin User' },
                                LogLength: 1024,
                                StartTime: '2026-12-09T09:55:00.000Z'
                            }
                        ]
                    }
                };
            }
            if (path === '/tooling/sobjects/ApexLog/07L000000000001AAA/Body') {
                return { body: '66.0 APEX_CODE,DEBUG\n10:00:00.001 (1000000)|EXECUTION_STARTED' };
            }
            if (method === 'DELETE' && path.startsWith('/composite/sobjects?ids=')) {
                deleteRequests.push(path);
                logsDeleted = true;
                return {
                    body: [
                        { id: '07L000000000001AAA', success: true, errors: [] },
                        { id: '07L000000000002AAA', success: true, errors: [] }
                    ]
                };
            }
            return undefined;
        });
        await flushPromises(10);

        const toastHandler = jest.fn();
        element.addEventListener('lightning__showtoast', toastHandler);

        // Open Debug Logs tab and select first log
        element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"]').click();
        await flushPromises(12);

        const logItems = element.shadowRoot.querySelectorAll('.sidebar-item');
        expect(logItems).toHaveLength(2);
        logItems[0].click();
        await flushPromises(10);

        const logsVis = element.shadowRoot.querySelector('[data-tool-component="logs"]');
        expect(logsVis.rawLogBody).toContain('EXECUTION_STARTED');

        // Safe Mode disables Delete All Logs button
        element.shadowRoot.querySelector('.safe-mode-trigger').click();
        await flushPromises();
        const deleteAllBtn = element.shadowRoot.querySelector('button[data-action="delete-all-logs"]');
        expect(deleteAllBtn.disabled).toBe(true);

        // Unlock Safe Mode
        element.shadowRoot.querySelector('.safe-mode-trigger').click();
        await flushPromises();
        expect(deleteAllBtn.disabled).toBe(false);

        // Click Delete All Logs -> opens destructive confirmation modal with exact count
        deleteAllBtn.click();
        await flushPromises(8);

        let modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Delete All Debug Logs');
        expect(modal.textContent).toContain('2 ApexLog record(s)');

        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(14);

        expect(deleteRequests).toHaveLength(1);
        expect(deleteRequests[0]).toContain('07L000000000001AAA');
        expect(deleteRequests[0]).toContain('07L000000000002AAA');
        expect(logsVis.rawLogBody).toBe('');
        expect(element.shadowRoot.querySelectorAll('.sidebar-item')).toHaveLength(0);

        // Clicking Delete All Logs when 0 logs exist shows info toast and does not open modal
        toastHandler.mockClear();
        deleteAllBtn.click();
        await flushPromises(8);
        expect(element.shadowRoot.querySelector('.safety-modal-dialog')).toBeNull();
        expect(toastHandler).toHaveBeenCalled();
        expect(toastHandler.mock.calls[0][0].detail.variant).toBe('info');
    });

    it('requires typing DELETE keyword before deleting all Debug Logs in Production', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        setupMockBridge(
            element,
            (payload) => {
                const path = payload.path || '';
                const method = (payload.method || 'GET').toUpperCase();
                if (path.startsWith('/tooling/query/?q=') && decodeURIComponent(path).includes('FROM ApexLog')) {
                    const decoded = decodeURIComponent(path);
                    if (decoded.includes('SELECT Id FROM ApexLog')) {
                        return {
                            body: {
                                done: true,
                                records: [{ Id: '07L000000000001AAA' }, { Id: '07L000000000002AAA' }]
                            }
                        };
                    }
                    return { body: { done: true, records: [] } };
                }
                if (method === 'DELETE' && path.startsWith('/composite/sobjects')) {
                    return {
                        body: [
                            { id: '07L000000000001AAA', success: true, errors: [] },
                            { id: '07L000000000002AAA', success: true, errors: [] }
                        ]
                    };
                }
                return undefined;
            },
            {
                isSandbox: false,
                organizationType: 'Enterprise Edition',
                instanceName: 'NA99'
            }
        );
        await flushPromises(10);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="logs"]').click();
        await flushPromises(10);

        // Unlock Safe Mode via production banner
        element.shadowRoot.querySelector('.prod-banner-btn').click();
        await flushPromises();

        const deleteAllBtn = element.shadowRoot.querySelector('button[data-action="delete-all-logs"]');
        expect(deleteAllBtn.disabled).toBe(false);
        deleteAllBtn.click();
        await flushPromises(8);

        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('Confirm Production Delete All Logs');
        expect(modal.querySelector('.safety-confirm-btn').disabled).toBe(true);

        const keywordInput = modal.querySelector('.safety-keyword-input');
        keywordInput.value = 'DELETE';
        keywordInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(modal.querySelector('.safety-confirm-btn').disabled).toBe(false);

        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(12);
        expect(element.shadowRoot.querySelector('.safety-modal-dialog')).toBeNull();
    });

    it('scopes Delete User Logs to the active log user filter', async () => {
        const element = createElement('c-org-cockpit-console', {
            is: OrgCockpitConsole
        });
        document.body.appendChild(element);
        await flushPromises(8);

        const queriedSoqls = [];
        const deletePaths = [];
        setupMockBridge(element, (payload) => {
            const path = payload.path || '';
            const method = (payload.method || 'GET').toUpperCase();
            if (path.startsWith('/tooling/query/?q=')) {
                const decoded = decodeURIComponent(path);
                queriedSoqls.push(decoded);
                if (decoded.includes('SELECT Id FROM ApexLog')) {
                    return { body: { done: true, records: [{ Id: '07L000000000099AAA' }] } };
                }
                return { body: { done: true, records: [] } };
            }
            if (method === 'DELETE' && path.startsWith('/composite/sobjects')) {
                deletePaths.push(path);
                return { body: [{ id: '07L000000000099AAA', success: true, errors: [] }] };
            }
            return undefined;
        });
        await flushPromises(10);

        element.shadowRoot.querySelector('button.nav-tab[data-tab="users"]').click();
        await flushPromises(10);

        const usersCmp = element.shadowRoot.querySelector('[data-tool-component="users"]');
        usersCmp.dispatchEvent(
            new CustomEvent('viewuserlogs', { detail: { userId: '005000000000USER1', userName: 'Jane Dev' } })
        );
        await flushPromises(10);

        const deleteBtn = element.shadowRoot.querySelector('button[data-action="delete-all-logs"]');
        expect(deleteBtn.textContent).toContain('Delete User Logs');

        deleteBtn.click();
        await flushPromises(8);

        const modal = element.shadowRoot.querySelector('.safety-modal-dialog');
        expect(modal).not.toBeNull();
        expect(modal.textContent).toContain('for Jane Dev');
        modal.querySelector('.safety-confirm-btn').click();
        await flushPromises(12);

        expect(queriedSoqls.some((q) => q.includes("WHERE LogUserId = '005000000000USER1'"))).toBe(true);
        expect(deletePaths).toEqual(['/composite/sobjects?ids=07L000000000099AAA&allOrNone=false']);
    });
});
