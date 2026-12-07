import { createElement } from 'lwc';
import { RefreshEventName } from 'lightning/refresh';
import SfSoqlWorkspace from 'c/sfSoqlWorkspace';

async function flushPromises(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

describe('c-sf-soql-workspace', () => {
    afterEach(() => {
        jest.useRealTimers();
        window.localStorage.clear();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('executes queries, renders results, supports openQuery, and gates delete via confirmWriteFn', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'DELETE') return { body: null };
            return {
                durationMs: 25,
                body: {
                    totalSize: 1,
                    records: [
                        {
                            attributes: { type: 'Account' },
                            Id: '0015g00000ABCDEAA5',
                            Name: 'Acme Corp'
                        }
                    ]
                }
            };
        });
        const confirmWriteFn = jest.fn().mockResolvedValue(true);

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.restRequestFn = restRequestFn;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            fields: [
                { name: 'Id', label: 'Id', type: 'id' },
                { name: 'Name', label: 'Name', type: 'string' }
            ]
        });
        el.confirmWriteFn = confirmWriteFn;
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, Name FROM Account LIMIT 5', { autoExecute: true });
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Acme Corp');

        const delBtn = el.shadowRoot.querySelector('button.icon-btn.danger');
        expect(delBtn).not.toBeNull();
        delBtn.click();
        await flushPromises();

        expect(confirmWriteFn).toHaveBeenCalledWith({
            operationType: 'row_delete',
            objectName: 'Account',
            recordCount: 1,
            recordId: '0015g00000ABCDEAA5'
        });
        expect(restRequestFn).toHaveBeenCalledWith('/sobjects/Account/0015g00000ABCDEAA5', 'DELETE');
    });

    it('locks grid inline editing and row deletion in readOnlyMode', async () => {
        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.readOnlyMode = true;
        el.restRequestFn = jest.fn().mockResolvedValue({
            durationMs: 10,
            body: {
                totalSize: 1,
                records: [{ attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme Corp' }]
            }
        });
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, Name FROM Account LIMIT 1', { autoExecute: true });
        await flushPromises();

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.filter-chip')).find((b) =>
            b.textContent.includes('Grid Inline Edit')
        );
        expect(editBtn.disabled).toBe(true);
        expect(editBtn.textContent).toContain('Locked');

        const delBtn = el.shadowRoot.querySelector('button.icon-btn.danger');
        expect(delBtn.disabled).toBe(true);
    });

    it('batches multi-row inline grid edits via SObject Collections PATCH /composite/sobjects', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (path === '/composite/sobjects' && method === 'PATCH') {
                return {
                    body: [
                        { id: '0015g00000ABCDEAA5', success: true },
                        { id: '0015g00000FGHIJAA5', success: true }
                    ]
                };
            }
            return {
                durationMs: 12,
                body: {
                    totalSize: 2,
                    records: [
                        { attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme One' },
                        { attributes: { type: 'Account' }, Id: '0015g00000FGHIJAA5', Name: 'Acme Two' }
                    ]
                }
            };
        });

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            fields: [
                { name: 'Id', label: 'Id', type: 'id' },
                { name: 'Name', label: 'Name', type: 'string' }
            ]
        });
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, Name FROM Account LIMIT 2', { autoExecute: true });
        await flushPromises();

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.filter-chip')).find((b) =>
            b.textContent.includes('Grid Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const cellInputs = el.shadowRoot.querySelectorAll('input.inline-input[data-col="Name"]');
        expect(cellInputs).toHaveLength(2);
        cellInputs[0].value = 'Acme One Updated';
        cellInputs[0].dispatchEvent(new CustomEvent('input'));
        cellInputs[1].value = 'Acme Two Updated';
        cellInputs[1].dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
            String(b.label || '').includes('Save')
        );
        saveBtn.click();
        await flushPromises(10);

        const batchCall = restRequestFn.mock.calls.find(
            ([path, method]) => path === '/composite/sobjects' && method === 'PATCH'
        );
        expect(batchCall).toBeDefined();
        expect(batchCall[2]).toEqual({
            allOrNone: false,
            records: [
                { attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme One Updated' },
                { attributes: { type: 'Account' }, Id: '0015g00000FGHIJAA5', Name: 'Acme Two Updated' }
            ]
        });
    });

    it('dispatches RefreshEvent on grid edit save and row delete, and opens Console Subtabs from result IDs', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') {
                return { body: [{ id: '0015g00000ABCDEAA5', success: true }] };
            }
            if (method === 'DELETE') {
                return { body: null };
            }
            return {
                durationMs: 9,
                body: {
                    totalSize: 1,
                    records: [{ attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme One' }]
                }
            };
        });

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.isConsoleNavigation = true;
        el.restRequestFn = restRequestFn;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            fields: [
                { name: 'Id', label: 'Id', type: 'id' },
                { name: 'Name', label: 'Name', type: 'string' }
            ]
        });
        document.body.appendChild(el);
        await flushPromises();

        const refreshHandler = jest.fn();
        const subtabHandler = jest.fn();
        el.addEventListener(RefreshEventName, refreshHandler);
        el.addEventListener('opensubtab', subtabHandler);

        el.openQuery('SELECT Id, Name FROM Account LIMIT 1', { autoExecute: true });
        await flushPromises();

        // Console subtab button on ID cell
        const subtabBtn = el.shadowRoot.querySelector('button.subtab-link-btn[data-id="0015g00000ABCDEAA5"]');
        expect(subtabBtn).not.toBeNull();
        subtabBtn.click();
        expect(subtabHandler).toHaveBeenCalledTimes(1);
        expect(subtabHandler.mock.calls[0][0].detail).toEqual({ recordId: '0015g00000ABCDEAA5' });

        // Grid edit save -> RefreshEvent
        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.filter-chip')).find((b) =>
            b.textContent.includes('Grid Inline Edit')
        );
        editBtn.click();
        await flushPromises();

        const cellInput = el.shadowRoot.querySelector('input.inline-input[data-col="Name"]');
        cellInput.value = 'Acme Renamed';
        cellInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
            String(b.label || '').includes('Save')
        );
        saveBtn.click();
        await flushPromises(8);
        expect(refreshHandler).toHaveBeenCalledTimes(1);

        // Row delete -> RefreshEvent
        const delBtn = el.shadowRoot.querySelector('button.icon-btn.danger[data-id="0015g00000ABCDEAA5"]');
        delBtn.click();
        await flushPromises(8);
        expect(refreshHandler).toHaveBeenCalledTimes(2);
    });

    it('debounces FROM autocomplete over large catalogs, populates textarea via renderedCallback, and accepts Tab mid-debounce', async () => {
        jest.useFakeTimers();

        const largeCatalog = [
            { name: 'My_Account_Note__c', label: 'My Account Note', keyPrefix: 'a09' },
            { name: 'Account', label: 'Account', keyPrefix: '001' },
            { name: 'Opportunity', label: 'Opportunity', keyPrefix: '006' }
        ];
        for (let i = 0; i < 1500; i++) {
            largeCatalog.push({
                name: `Custom_Obj_${String(i).padStart(4, '0')}__c`,
                label: `Custom Obj ${i}`,
                keyPrefix: `a${String(i % 90).padStart(2, '0')}`
            });
        }

        const getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            fields: [
                { name: 'Id', label: 'Id', type: 'id' },
                { name: 'Name', label: 'Name', type: 'string' }
            ]
        });

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.allObjectsList = largeCatalog;
        el.getObjectDescribeFn = getObjectDescribeFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.soql-editor');
        expect(editor).not.toBeNull();
        expect(editor.value).toContain('SELECT Id, Name, CreatedDate, LastModifiedDate FROM Account');

        // Rapid typing after FROM does not update autocomplete pills until debounce settles
        const q1 = 'SELECT Id FROM A';
        editor.value = q1;
        editor.selectionStart = q1.length;
        editor.selectionEnd = q1.length;
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.suggestion-pill').length).toBe(0);

        const q2 = 'SELECT Id FROM Acc';
        editor.value = q2;
        editor.selectionStart = q2.length;
        editor.selectionEnd = q2.length;
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.suggestion-pill').length).toBe(0);

        // Snapshot immediately sees latest typed query even mid-debounce
        expect(el.getWorkspaceSnapshot().queryTabs[0].queryText).toBe(q2);

        // Advance past 120ms debounce -> shows prioritized SObject suggestions (Account before My_Account_Note__c)
        jest.advanceTimersByTime(130);
        await flushPromises();

        const pills = Array.from(el.shadowRoot.querySelectorAll('.suggestion-pill')).map((p) => p.dataset.token);
        expect(pills).toEqual(['Account', 'My_Account_Note__c']);

        // Typing another prefix + pressing Tab mid-debounce flushes and inserts top match immediately
        const q3 = 'SELECT Id FROM Opp';
        editor.value = q3;
        editor.selectionStart = q3.length;
        editor.selectionEnd = q3.length;
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe('SELECT Id FROM Opportunity');
    });

    it('opens Formula Playground with SOQL result IDs and simulates dirty grid edits', async () => {
        const restRequestFn = jest.fn(async () => ({
            durationMs: 15,
            body: {
                totalSize: 1,
                records: [{ attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme Corp' }]
            }
        }));
        const evaluateFormulaFn = jest.fn(async () =>
            JSON.stringify({
                valid: true,
                objectApiName: 'Account',
                returnType: 'STRING',
                autoDetected: true,
                referencedFields: ['Name'],
                referencedFieldMeta: [{ apiName: 'Name', label: 'Account Name', type: 'string' }],
                rows: [
                    {
                        recordId: '0015g00000ABCDEAA5',
                        displayName: 'Acme Corp',
                        referencedValues: { Name: 'Acme Corp' },
                        value: 'ACME CORP',
                        formattedValue: 'ACME CORP',
                        isNull: false,
                        error: ''
                    }
                ],
                summary: { evaluatedCount: 1, nullCount: 0, errorCount: 0, durationMs: 8, cpuTimeMs: 4, queriesUsed: 1 }
            })
        );
        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                operation: 'update',
                objectApiName: 'Account',
                durationMs: 14,
                summary: {
                    total: 1,
                    succeeded: 1,
                    failed: 0,
                    changedRecordCount: 1,
                    totalFieldChanges: 1,
                    automationChanges: 0,
                    formulaChanges: 0
                },
                limits: {
                    queries: { used: 0, max: 100, pct: 0 },
                    queryRows: { used: 0, max: 50000, pct: 0 },
                    dmlStatements: { used: 1, max: 150, pct: 0.7 },
                    dmlRows: { used: 1, max: 10000, pct: 0 },
                    cpuTimeMs: { used: 8, max: 10000, pct: 0.1 },
                    heapSizeBytes: { used: 512, max: 6291456, pct: 0 }
                },
                sideEffectWarnings: [{ severity: 'advisory', message: 'Rolled back via Savepoint.' }],
                rows: [{ rowNumber: 1, recordId: '0015g00000ABCDEAA5', success: true, action: 'Updated', diffs: [] }]
            })
        );

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.restRequestFn = restRequestFn;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            fields: [
                { name: 'Id', label: 'Id', type: 'id', updateable: false },
                { name: 'Name', label: 'Name', type: 'string', updateable: true }
            ]
        });
        el.evaluateFormulaFn = evaluateFormulaFn;
        el.simulateDmlFn = simulateDmlFn;
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, Name FROM Account LIMIT 5', { autoExecute: true });
        await flushPromises(10);

        const fpToggle = el.shadowRoot.querySelector('lightning-button[data-action="toggle-soql-formula-playground"]');
        expect(fpToggle).not.toBeNull();
        fpToggle.click();
        await flushPromises(8);

        const pg = el.shadowRoot.querySelector('c-sf-formula-playground');
        expect(pg).not.toBeNull();
        expect(pg.soqlRecordIds).toEqual(['0015g00000ABCDEAA5']);

        // Toggle grid inline edit, modify Name cell, and simulate grid edits
        const gridEditChip = Array.from(el.shadowRoot.querySelectorAll('button.filter-chip')).find((b) =>
            b.textContent.includes('Grid Inline Edit')
        );
        gridEditChip.click();
        await flushPromises();

        const cellInput = el.shadowRoot.querySelector('input[data-col="Name"]');
        cellInput.value = 'Acme Edited';
        cellInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const simGridBtn = el.shadowRoot.querySelector('lightning-button[data-action="simulate-grid-edits"]');
        expect(simGridBtn).not.toBeNull();
        simGridBtn.click();
        await flushPromises(10);

        expect(simulateDmlFn).toHaveBeenCalledTimes(1);
        expect(el.shadowRoot.querySelector('c-sf-simulation-drawer')).not.toBeNull();
    });

    it('supports getObjectsCatalogFn for SOQL autocomplete without copying via allObjectsList', async () => {
        jest.useFakeTimers();

        const catalog = [
            {
                name: 'Account',
                label: 'Account',
                keyPrefix: '001',
                _nameLower: 'account',
                _labelLower: 'account',
                _prefixLower: '001'
            },
            {
                name: 'Asset',
                label: 'Asset',
                keyPrefix: '02i',
                _nameLower: 'asset',
                _labelLower: 'asset',
                _prefixLower: '02i'
            }
        ];

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.getObjectsCatalogFn = () => catalog;
        el.objectsCatalogVersion = 1;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({ name: 'Account', fields: [] });
        document.body.appendChild(el);
        await flushPromises();

        const textarea = el.shadowRoot.querySelector('textarea.soql-editor');
        textarea.value = 'SELECT Id FROM Ass';
        textarea.selectionStart = textarea.value.length;
        textarea.selectionEnd = textarea.value.length;
        textarea.dispatchEvent(new CustomEvent('input'));

        jest.advanceTimersByTime(150);
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('Asset');
    });
});
