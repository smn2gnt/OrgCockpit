import { createElement } from 'lwc';
import { RefreshEventName } from 'lightning/refresh';
import { updateRecord } from 'lightning/uiRecordApi';
import SfRecordInspector from 'c/sfRecordInspector';

const SHOW_TOAST_EVENT = 'lightning__showtoast';

async function flushPromises(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const ACCOUNT_DESCRIBE = {
    name: 'Account',
    label: 'Account',
    fields: [
        { name: 'Id', label: 'Account ID', type: 'id', updateable: false },
        { name: 'Name', label: 'Account Name', type: 'string', length: 255, updateable: true },
        {
            name: 'Industry',
            label: 'Industry',
            type: 'picklist',
            updateable: true,
            picklistValues: [{ value: 'Tech', label: 'Tech', active: true }]
        },
        { name: 'Active__c', label: 'Active', type: 'boolean', custom: true, updateable: true }
    ]
};

describe('c-sf-record-inspector', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('inspects all fields, filters, inline-edits, and invokes confirmWriteFn before saving', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') return { body: null };
            return {
                body: {
                    Id: '0015g00000ABCDEAA5',
                    Name: 'Acme Corp',
                    Industry: 'Tech',
                    Active__c: true
                }
            };
        });
        const confirmWriteFn = jest.fn().mockResolvedValue(true);

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        el.confirmWriteFn = confirmWriteFn;
        document.body.appendChild(el);
        await flushPromises();

        await el.inspect('0015g00000ABCDE');
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Acme Corp');
        expect(el.shadowRoot.textContent).toContain('0015g00000ABCDEAA5');

        // Enable inline edit and modify Name
        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const nameInput = el.shadowRoot.querySelector('input.inline-input[data-field="Name"]');
        expect(nameInput).not.toBeNull();
        nameInput.value = 'Acme Updated';
        nameInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find(
            (b) => b.label === 'Save Changes'
        );
        saveBtn.click();
        await flushPromises();

        expect(confirmWriteFn).toHaveBeenCalledWith({
            operationType: 'record_save',
            objectName: 'Account',
            recordCount: 1
        });
        expect(restRequestFn).toHaveBeenCalledWith('/sobjects/Account/0015g00000ABCDEAA5', 'PATCH', {
            Name: 'Acme Updated'
        });
    });

    it('locks inline editing when readOnlyMode is enabled', async () => {
        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.readOnlyMode = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = jest.fn().mockResolvedValue({
            body: { Id: '0015g00000ABCDEAA5', Name: 'Acme Corp' }
        });
        document.body.appendChild(el);
        await flushPromises();

        await el.inspect('0015g00000ABCDEAA5');
        await flushPromises();

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        expect(editBtn.disabled).toBe(true);
        expect(editBtn.textContent).toContain('Locked (Safe Mode)');
        expect(el.shadowRoot.querySelector('input.inline-input')).toBeNull();
    });

    it('uses SOSL-first quick record finder and falls back to SOQL LIKE when SOSL returns empty', async () => {
        const restRequestFn = jest.fn(async (path) => {
            if (path.startsWith('/search/?q=')) {
                const decoded = decodeURIComponent(path);
                if (decoded.includes('FIND {Acme*}')) {
                    return { body: { searchRecords: [{ Id: '0015g00000ABCDEAA5', Name: 'Acme SOSL' }] } };
                }
                return { body: { searchRecords: [] } };
            }
            return { body: { records: [{ Id: '0015g00000FALLBAA5', Name: 'Fallback Account' }] } };
        });

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const finderToggle = el.shadowRoot.querySelector('button[data-action="toggle-record-finder"]');
        expect(finderToggle).not.toBeNull();
        finderToggle.click();
        await flushPromises();

        const inputs = el.shadowRoot.querySelectorAll('lightning-input');
        const termInput = Array.from(inputs).find((inp) =>
            String(inp.placeholder || inp.getAttribute('placeholder') || '').includes('Find record')
        );
        termInput.value = 'Acme';
        termInput.dispatchEvent(new CustomEvent('change', { detail: { value: 'Acme' } }));
        await flushPromises();

        const findBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) => b.label === 'Find');
        findBtn.click();
        await flushPromises();

        expect(restRequestFn.mock.calls[0][0]).toContain('/search/?q=');
        expect(el.shadowRoot.textContent).toContain('Acme SOSL');

        termInput.value = 'Fallback';
        termInput.dispatchEvent(new CustomEvent('change', { detail: { value: 'Fallback' } }));
        await flushPromises();
        findBtn.click();
        await flushPromises();

        expect(restRequestFn.mock.calls.some(([p]) => p.startsWith('/query/?q='))).toBe(true);
        expect(el.shadowRoot.textContent).toContain('Fallback Account');
    });

    it('dispatches RefreshEvent and recordsmodified on inline save and opens Console Subtabs when enabled', async () => {
        const describeWithOwner = {
            ...ACCOUNT_DESCRIBE,
            fields: [
                ...ACCOUNT_DESCRIBE.fields,
                {
                    name: 'OwnerId',
                    label: 'Owner ID',
                    type: 'reference',
                    relationshipName: 'Owner',
                    updateable: false
                }
            ]
        };
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') return { body: null };
            return {
                body: {
                    Id: '0015g00000ABCDEAA5',
                    Name: 'Acme Corp',
                    Industry: 'Tech',
                    Active__c: true,
                    OwnerId: '0055g00000OWNERAA1',
                    Owner: { Name: 'Jane Admin' }
                }
            };
        });

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.isConsoleNavigation = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(describeWithOwner);
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const refreshHandler = jest.fn();
        const modifiedHandler = jest.fn();
        const subtabHandler = jest.fn();
        el.addEventListener(RefreshEventName, refreshHandler);
        el.addEventListener('recordsmodified', modifiedHandler);
        el.addEventListener('opensubtab', subtabHandler);

        await el.inspect('0015g00000ABCDEAA5');
        await flushPromises();

        // Reference field Subtab button dispatches opensubtab
        const refSubtabBtn = el.shadowRoot.querySelector('button.subtab-btn[data-id="0055g00000OWNERAA1"]');
        expect(refSubtabBtn).not.toBeNull();
        refSubtabBtn.click();
        expect(subtabHandler).toHaveBeenCalledTimes(1);
        expect(subtabHandler.mock.calls[0][0].detail).toEqual({
            recordId: '0055g00000OWNERAA1',
            label: 'Jane Admin'
        });

        // Toolbar Actions menu -> Open Subtab dispatches opensubtab for current record
        const actionsMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="record-actions-menu"]');
        expect(actionsMenu).not.toBeNull();
        actionsMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'open-subtab' } }));
        await flushPromises();
        expect(subtabHandler).toHaveBeenCalledTimes(2);
        expect(subtabHandler.mock.calls[1][0].detail).toEqual({
            recordId: '0015g00000ABCDEAA5',
            label: 'Account'
        });

        // Inline edit + save dispatches RefreshEvent & recordsmodified
        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const nameInput = el.shadowRoot.querySelector('input.inline-input[data-field="Name"]');
        nameInput.value = 'Acme Sync';
        nameInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find(
            (b) => b.label === 'Save Changes'
        );
        saveBtn.click();
        await flushPromises(8);

        expect(refreshHandler).toHaveBeenCalledTimes(1);
        expect(modifiedHandler).toHaveBeenCalledTimes(1);
        expect(modifiedHandler.mock.calls[0][0].detail).toEqual({
            recordIds: ['0015g00000ABCDEAA5'],
            objectName: 'Account',
            action: 'update',
            source: 'inspector'
        });
    });

    it('loads open Console tabs into Diff Console Tabs workbench, compares side-by-side, toggles Changed Only, and swaps A/B', async () => {
        const restRequestFn = jest.fn(async (path) => {
            if (path.includes('0015g00000TAB01AA1')) {
                return { body: { Id: '0015g00000TAB01AA1', Name: 'Acme West', Industry: 'Tech', Active__c: true } };
            }
            if (path.includes('0015g00000TAB02AA2')) {
                return { body: { Id: '0015g00000TAB02AA2', Name: 'Acme East', Industry: 'Tech', Active__c: false } };
            }
            return { body: {} };
        });

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.isConsoleNavigation = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        el.getConsoleTabsFn = jest.fn().mockResolvedValue([
            {
                tabId: 'ctab_1',
                recordId: '0015g00000TAB01AA1',
                objectApiName: 'Account',
                title: 'Acme West',
                isFocused: true
            },
            {
                tabId: 'ctab_2',
                recordId: '0015g00000TAB02AA2',
                objectApiName: 'Account',
                title: 'Acme East',
                isFocused: false
            }
        ]);
        document.body.appendChild(el);
        await flushPromises();

        const actionsMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="record-actions-menu"]');
        expect(actionsMenu).not.toBeNull();
        actionsMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'diff-console-tabs' } }));
        await flushPromises(12);

        // Changed Only is active by default: Id, Name, Active__c changed (3 rows); Industry is same
        expect(el.shadowRoot.textContent).toContain('3 changed');
        expect(el.shadowRoot.textContent).toContain('1 same');
        expect(el.shadowRoot.querySelectorAll('.diff-table tbody tr')).toHaveLength(3);

        // Disable Changed Only -> shows all 4 fields
        el.shadowRoot.querySelector('button[data-action="diff-changes-only"]').click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.diff-table tbody tr')).toHaveLength(4);

        // Swap A <-> B -> re-runs comparison with swapped record IDs
        el.shadowRoot.querySelector('lightning-button[data-action="swap-diff"]').click();
        await flushPromises(12);
        const leftInput = el.shadowRoot.querySelector('input.diff-id-input-left');
        const rightInput = el.shadowRoot.querySelector('input.diff-id-input-right');
        expect(leftInput.value).toBe('0015g00000TAB02AA2');
        expect(rightInput.value).toBe('0015g00000TAB01AA1');
    });

    it('simulates dirty inline edits via Savepoint dry-run and launches Formula Playground from fx button', async () => {
        const describeWithFormula = {
            ...ACCOUNT_DESCRIBE,
            fields: [
                ...ACCOUNT_DESCRIBE.fields,
                {
                    name: 'Summary__c',
                    label: 'Summary',
                    type: 'string',
                    custom: true,
                    calculated: true,
                    calculatedFormula: 'Name & " (" & TEXT(Industry) & ")"',
                    updateable: false
                }
            ]
        };

        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                operation: 'update',
                objectApiName: 'Account',
                durationMs: 18,
                summary: {
                    total: 1,
                    succeeded: 1,
                    failed: 0,
                    changedRecordCount: 1,
                    totalFieldChanges: 2,
                    automationChanges: 0,
                    formulaChanges: 1
                },
                limits: {
                    queries: { used: 1, max: 100, pct: 1 },
                    queryRows: { used: 1, max: 50000, pct: 0 },
                    dmlStatements: { used: 1, max: 150, pct: 0.7 },
                    dmlRows: { used: 1, max: 10000, pct: 0 },
                    cpuTimeMs: { used: 12, max: 10000, pct: 0.1 },
                    heapSizeBytes: { used: 1024, max: 6291456, pct: 0 }
                },
                sideEffectWarnings: [{ severity: 'advisory', message: 'Rolled back via Savepoint.' }],
                rows: [
                    {
                        rowNumber: 1,
                        recordId: '0015g00000ABCDEAA5',
                        success: true,
                        action: 'Updated',
                        diffs: [
                            {
                                apiName: 'Name',
                                label: 'Account Name',
                                changed: true,
                                changeSource: 'USER_INPUT',
                                beforeValue: 'Acme Corp',
                                afterValue: 'Acme Simulated'
                            },
                            {
                                apiName: 'Summary__c',
                                label: 'Summary',
                                changed: true,
                                changeSource: 'FORMULA_ROLLUP',
                                beforeValue: 'Acme Corp (Tech)',
                                afterValue: 'Acme Simulated (Tech)'
                            }
                        ]
                    }
                ]
            })
        );

        const evaluateFormulaFn = jest.fn(async () =>
            JSON.stringify({
                valid: true,
                objectApiName: 'Account',
                returnType: 'STRING',
                autoDetected: true,
                referencedFields: ['Name', 'Industry'],
                referencedFieldMeta: [
                    { apiName: 'Name', label: 'Account Name', type: 'string' },
                    { apiName: 'Industry', label: 'Industry', type: 'picklist' }
                ],
                rows: [
                    {
                        recordId: '0015g00000ABCDEAA5',
                        displayName: 'Acme Corp',
                        referencedValues: { Name: 'Acme Simulated', Industry: 'Tech' },
                        value: 'Acme Simulated (Tech)',
                        formattedValue: 'Acme Simulated (Tech)',
                        isNull: false,
                        error: ''
                    }
                ],
                summary: { evaluatedCount: 1, nullCount: 0, errorCount: 0, durationMs: 9, cpuTimeMs: 4, queriesUsed: 1 }
            })
        );

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(describeWithFormula);
        el.restRequestFn = jest.fn(async () => ({
            body: {
                Id: '0015g00000ABCDEAA5',
                Name: 'Acme Corp',
                Industry: 'Tech',
                Active__c: true,
                Summary__c: 'Acme Corp (Tech)'
            }
        }));
        el.simulateDmlFn = simulateDmlFn;
        el.evaluateFormulaFn = evaluateFormulaFn;

        document.body.appendChild(el);
        await flushPromises();

        await el.inspect('0015g00000ABCDEAA5');
        await flushPromises(8);

        // Enable inline edit & modify Name
        const editChip = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        editChip.click();
        await flushPromises();

        const nameInput = el.shadowRoot.querySelector('input[data-field="Name"]');
        nameInput.value = 'Acme Simulated';
        nameInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        // Click Simulate (Dry Run)
        const simBtn = el.shadowRoot.querySelector('lightning-button[data-action="simulate-record-edits"]');
        expect(simBtn).not.toBeNull();
        simBtn.click();
        await flushPromises(12);

        expect(simulateDmlFn).toHaveBeenCalledTimes(1);
        const simReq = JSON.parse(simulateDmlFn.mock.calls[0][0].requestJson);
        expect(simReq.operation).toBe('update');
        expect(simReq.records[0].Name).toBe('Acme Simulated');

        const drawer = el.shadowRoot.querySelector('c-sf-simulation-drawer');
        expect(drawer).not.toBeNull();
        expect(drawer.shadowRoot.textContent).toContain('Acme Simulated (Tech)');

        // Click 'fx' button on Summary__c formula row -> opens & evaluates Formula Playground
        const fxBtn = el.shadowRoot.querySelector('button.formula-test-btn');
        expect(fxBtn).not.toBeNull();
        fxBtn.click();
        await flushPromises(12);

        expect(evaluateFormulaFn).toHaveBeenCalledTimes(1);
        const playground = el.shadowRoot.querySelector('c-sf-formula-playground');
        expect(playground).not.toBeNull();
        expect(playground.shadowRoot.textContent).toContain('Acme Simulated (Tech)');
    });

    it('surfaces HTTP 4xx REST validation errors directly without falling back to updateRecord', async () => {
        updateRecord.mockClear();
        const restErr = new Error(
            'FIELD_CUSTOM_VALIDATION_EXCEPTION: Tracking Number is required when Status is set to Shipped. [Fields: Tracking_Number__c]'
        );
        restErr.status = 400;

        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') {
                throw restErr;
            }
            return {
                body: {
                    Id: '0015g00000ABCDEAA5',
                    Name: 'Acme Corp',
                    Industry: 'Tech',
                    Active__c: true
                }
            };
        });

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const toastHandler = jest.fn();
        el.addEventListener(SHOW_TOAST_EVENT, toastHandler);

        await el.inspect('0015g00000ABCDEAA5');
        await flushPromises();

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const nameInput = el.shadowRoot.querySelector('input.inline-input[data-field="Name"]');
        nameInput.value = 'Invalid Update';
        nameInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find(
            (b) => b.label === 'Save Changes'
        );
        saveBtn.click();
        await flushPromises(8);

        expect(updateRecord).not.toHaveBeenCalled();
        expect(toastHandler).toHaveBeenCalledTimes(1);
        const toastDetail = toastHandler.mock.calls[0][0].detail;
        expect(toastDetail.variant).toBe('error');
        expect(toastDetail.message).toContain('Tracking Number is required when Status is set to Shipped.');
        expect(toastDetail.message).not.toContain('[object Object]');
    });

    it('extracts fieldErrors from LDS updateRecord fallback errors without [object Object]', async () => {
        updateRecord.mockRejectedValueOnce({
            status: 400,
            body: {
                message: 'An error occurred while trying to update the record.',
                output: {
                    fieldErrors: {
                        Tracking_Number__c: [{ message: 'Tracking Number is required when Status is set to Shipped.' }]
                    },
                    errors: []
                }
            }
        });

        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') {
                const transportErr = new Error('');
                transportErr.status = 503;
                throw transportErr;
            }
            return {
                body: {
                    Id: '0015g00000ABCDEAA5',
                    Name: 'Acme Corp',
                    Industry: 'Tech',
                    Active__c: true
                }
            };
        });

        const el = createElement('c-sf-record-inspector', { is: SfRecordInspector });
        el.bridgeReady = true;
        el.resolveObjectNameFn = jest.fn().mockResolvedValue('Account');
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const toastHandler = jest.fn();
        el.addEventListener(SHOW_TOAST_EVENT, toastHandler);

        await el.inspect('0015g00000ABCDEAA5');
        await flushPromises();

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const nameInput = el.shadowRoot.querySelector('input.inline-input[data-field="Name"]');
        nameInput.value = 'Fallback Update';
        nameInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find(
            (b) => b.label === 'Save Changes'
        );
        saveBtn.click();
        await flushPromises(8);

        expect(updateRecord).toHaveBeenCalledTimes(1);
        expect(toastHandler).toHaveBeenCalledTimes(1);
        const toastDetail = toastHandler.mock.calls[0][0].detail;
        expect(toastDetail.message).toContain('Tracking Number is required when Status is set to Shipped.');
        expect(toastDetail.message).not.toContain('[object Object]');
    });
});
