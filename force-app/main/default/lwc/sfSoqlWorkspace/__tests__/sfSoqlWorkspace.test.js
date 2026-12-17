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

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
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

        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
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
        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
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

        const fpToggle = el.shadowRoot.querySelector('button[data-action="toggle-soql-formula-playground"]');
        expect(fpToggle).not.toBeNull();
        fpToggle.click();
        await flushPromises(8);

        const pg = el.shadowRoot.querySelector('c-sf-formula-playground');
        expect(pg).not.toBeNull();
        expect(pg.soqlRecordIds).toEqual(['0015g00000ABCDEAA5']);

        // Toggle grid inline edit, modify Name cell, and simulate grid edits
        const gridEditChip = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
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

    it('provides inline Saved Queries, Save input (Enter key), and History menus with clear support', async () => {
        const restRequestFn = jest.fn(async () => ({
            durationMs: 5,
            body: {
                totalSize: 1,
                records: [{ attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Acme Corp' }]
            }
        }));

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.soql-editor');
        const savedMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="saved-queries-menu"]');
        const historyMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="query-history-menu"]');
        expect(savedMenu).not.toBeNull();
        expect(historyMenu).not.toBeNull();
        expect(savedMenu.label).toBe('Saved (0)');

        // Type custom query and save via Enter key in .soql-save-input
        editor.value = 'SELECT Id, Type FROM Account LIMIT 10';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const saveInput = el.shadowRoot.querySelector('input.soql-save-input');
        expect(saveInput).not.toBeNull();
        saveInput.value = 'Top 10 Accounts';
        saveInput.dispatchEvent(new CustomEvent('input'));
        saveInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));
        await flushPromises();

        expect(savedMenu.label).toBe('Saved (1)');
        const savedItem = savedMenu.items.find((it) => it.label === 'Top 10 Accounts');
        expect(savedItem).toBeDefined();

        // Clear editor via Clear button, then restore from Saved menu
        el.shadowRoot.querySelector('button[data-action="clear-soql"]').click();
        await flushPromises();
        expect(editor.value).toBe('');

        savedMenu.dispatchEvent(new CustomEvent('select', { detail: { id: savedItem.id } }));
        await flushPromises();
        expect(editor.value).toBe('SELECT Id, Type FROM Account LIMIT 10');

        // Execute query -> populates History menu
        const runBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) => b.label === 'Run');
        runBtn.click();
        await flushPromises(8);
        expect(historyMenu.label).toBe('History (1)');

        const histItem = historyMenu.items[0];
        el.shadowRoot.querySelector('button[data-action="clear-soql"]').click();
        await flushPromises();
        expect(editor.value).toBe('');

        historyMenu.dispatchEvent(new CustomEvent('select', { detail: { id: histItem.id } }));
        await flushPromises();
        expect(editor.value).toBe('SELECT Id, Type FROM Account LIMIT 10');

        // Clear History
        historyMenu.dispatchEvent(new CustomEvent('select', { detail: { id: '__clear_history__' } }));
        await flushPromises();
        expect(historyMenu.label).toBe('History (0)');
    });

    it('auto-closes (, single-quote, and { with cursor between them, supports skip-over, wrapping, backspace, and delimiter warning', async () => {
        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.soql-editor');

        // 1. Typing '(' inserts '()' and puts cursor between them
        editor.value = 'SELECT Id FROM Account WHERE Id IN ';
        editor.selectionStart = editor.value.length;
        editor.selectionEnd = editor.value.length;
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: '(', cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe('SELECT Id FROM Account WHERE Id IN ()');
        expect(editor.selectionStart).toBe(editor.value.length - 1);
        expect(editor.selectionEnd).toBe(editor.value.length - 1);

        // 2. Typing "'" inside () inserts "''" with cursor between them
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: "'", cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe("SELECT Id FROM Account WHERE Id IN ('')");
        expect(editor.selectionStart).toBe(editor.value.length - 2);

        // 3. Typing "'" at closing "'" skips over instead of adding another quote
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: "'", cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe("SELECT Id FROM Account WHERE Id IN ('')");
        expect(editor.selectionStart).toBe(editor.value.length - 1);

        // 4. Selecting text and typing "'" wraps selection
        editor.value = 'SELECT Id FROM Account WHERE Name = Acme';
        editor.selectionStart = 36;
        editor.selectionEnd = 40;
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: "'", cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe("SELECT Id FROM Account WHERE Name = 'Acme'");
        expect(editor.selectionStart).toBe(37);
        expect(editor.selectionEnd).toBe(41);

        // 5. Typing '{' inserts '{}' with cursor between them, and Backspace deletes the pair
        editor.value = 'FIND ';
        editor.selectionStart = 5;
        editor.selectionEnd = 5;
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: '{', cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe('FIND {}');
        expect(editor.selectionStart).toBe(6);

        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe('FIND ');
        expect(editor.selectionStart).toBe(5);

        // 6. Live delimiter warning appears on unclosed quote and clears when balanced
        editor.value = "SELECT Id FROM Account WHERE Name = 'Acme";
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        const warnBadge = el.shadowRoot.querySelector('[data-section="delimiter-warning"]');
        expect(warnBadge).not.toBeNull();
        expect(warnBadge.textContent).toContain("Unclosed single quote '");

        editor.value = "SELECT Id FROM Account WHERE Name = 'Acme'";
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelector('[data-section="delimiter-warning"]')).toBeNull();
    });

    it('supports Quote Selection as IN (...) macro and Copy IDs as SOQL IN (...) export action', async () => {
        const writeTextMock = jest.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: writeTextMock },
            configurable: true
        });

        const restRequestFn = jest.fn(async () => ({
            durationMs: 8,
            body: {
                totalSize: 2,
                records: [
                    { attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'One' },
                    { attributes: { type: 'Account' }, Id: '0015g00000FGHIJAA5', Name: 'Two' }
                ]
            }
        }));

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.soql-editor');
        editor.value = 'SELECT Id FROM Account WHERE Name IN Acme\nBeta';
        editor.selectionStart = 37;
        editor.selectionEnd = editor.value.length;
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const macroMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="soql-macro-menu"]');
        macroMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'quote-in-list' } }));
        await flushPromises();
        expect(editor.value).toBe("SELECT Id FROM Account WHERE Name IN ('Acme', 'Beta')");

        el.openQuery('SELECT Id, Name FROM Account LIMIT 2', { autoExecute: true });
        await flushPromises(8);

        const exportMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="soql-export-menu"]');
        exportMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'copy-ids-in' } }));
        await flushPromises();

        expect(writeTextMock).toHaveBeenCalledWith("('0015g00000ABCDEAA5', '0015g00000FGHIJAA5')");
    });

    it('renders metadata-aware controls (picklist, boolean, date, number) and locks read-only fields in Grid Inline Edit', async () => {
        const restRequestFn = jest.fn(async (path, method = 'GET') => {
            if (method === 'PATCH') {
                return { body: null };
            }
            return {
                durationMs: 11,
                body: {
                    totalSize: 1,
                    records: [
                        {
                            attributes: { type: 'Opportunity' },
                            Id: '0065g00000OPP01AA1',
                            StageName: 'Prospecting',
                            IsPrivate: false,
                            CloseDate: '2026-12-31',
                            Amount: 5000,
                            Summary__c: 'Computed'
                        }
                    ]
                }
            };
        });

        const getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Opportunity',
            fields: [
                { name: 'Id', label: 'Opportunity ID', type: 'id', updateable: false },
                {
                    name: 'StageName',
                    label: 'Stage',
                    type: 'picklist',
                    updateable: true,
                    nillable: false,
                    picklistValues: [
                        { value: 'Prospecting', label: 'Prospecting', active: true },
                        { value: 'Closed Won', label: 'Closed Won', active: true },
                        { value: 'Legacy', label: 'Legacy', active: false }
                    ]
                },
                { name: 'IsPrivate', label: 'Private', type: 'boolean', updateable: true },
                { name: 'CloseDate', label: 'Close Date', type: 'date', updateable: true },
                { name: 'Amount', label: 'Amount', type: 'currency', updateable: true },
                { name: 'Summary__c', label: 'Summary', type: 'string', updateable: false, calculated: true }
            ]
        });

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        el.getObjectDescribeFn = getObjectDescribeFn;
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, StageName, IsPrivate, CloseDate, Amount, Summary__c FROM Opportunity LIMIT 1', {
            autoExecute: true
        });
        await flushPromises(10);

        // Column header includes metadata tooltip
        const stageHeader = el.shadowRoot.querySelector('.sortable-th[data-col="StageName"]');
        expect(stageHeader.title).toContain('Stage (StageName)');
        expect(stageHeader.title).toContain('PICKLIST');

        // Enable Grid Inline Edit
        const editBtn = Array.from(el.shadowRoot.querySelectorAll('button.oc-btn-toggle')).find((b) =>
            b.textContent.includes('Grid Inline Edit')
        );
        editBtn.click();
        await flushPromises(6);

        // Picklist renders <select> with active options only (and no -- None -- when nillable=false)
        const stageSelect = el.shadowRoot.querySelector('select.inline-input[data-col="StageName"]');
        expect(stageSelect).not.toBeNull();
        const optionValues = Array.from(stageSelect.querySelectorAll('option')).map((o) => o.value);
        expect(optionValues).toEqual(['Prospecting', 'Closed Won']);

        // Boolean renders checkbox, Date renders date input, Currency renders number input
        const boolInput = el.shadowRoot.querySelector('input[type="checkbox"][data-col="IsPrivate"]');
        const dateInput = el.shadowRoot.querySelector('input[type="date"][data-col="CloseDate"]');
        const numInput = el.shadowRoot.querySelector('input[type="number"][data-col="Amount"]');
        expect(boolInput).not.toBeNull();
        expect(dateInput).not.toBeNull();
        expect(numInput).not.toBeNull();

        // Non-updateable formula field stays read-only (no input rendered)
        expect(el.shadowRoot.querySelector('[data-col="Summary__c"].inline-input')).toBeNull();

        // Edit picklist and boolean, then save
        stageSelect.value = 'Closed Won';
        stageSelect.dispatchEvent(new CustomEvent('change'));
        boolInput.checked = true;
        boolInput.dispatchEvent(new CustomEvent('change'));
        await flushPromises();

        const saveBtn = Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
            String(b.label || '').includes('Save')
        );
        saveBtn.click();
        await flushPromises(10);

        const patchCall = restRequestFn.mock.calls.find(
            ([path, method]) => path === '/sobjects/Opportunity/0065g00000OPP01AA1' && method === 'PATCH'
        );
        expect(patchCall).toBeDefined();
        expect(patchCall[2]).toEqual({
            StageName: 'Closed Won',
            IsPrivate: true
        });
    });

    it('displays ISO datetime cells in local time when displayLocalTime is enabled while exports keep original UTC', async () => {
        const rawUtc = '2026-12-10T05:23:44.000+0000';
        const writeTextMock = jest.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            value: { writeText: writeTextMock },
            configurable: true
        });

        const restRequestFn = jest.fn(async () => ({
            durationMs: 7,
            body: {
                totalSize: 1,
                records: [
                    {
                        attributes: { type: 'Account' },
                        Id: '0015g00000ABCDEAA5',
                        Name: 'Acme Time',
                        CreatedDate: rawUtc
                    }
                ]
            }
        }));

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.displayLocalTime = true;
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        el.openQuery('SELECT Id, Name, CreatedDate FROM Account LIMIT 1', { autoExecute: true });
        await flushPromises(8);

        const spans = Array.from(el.shadowRoot.querySelectorAll('tbody td span.mono'));
        const createdSpan = spans.find((s) => s.title && s.title.includes(rawUtc));
        expect(createdSpan).not.toBeUndefined();
        expect(createdSpan.textContent).not.toBe(rawUtc);

        // Export (Copy CSV) must still contain the exact original UTC timestamp
        const exportMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="soql-export-menu"]');
        exportMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'copy-csv' } }));
        await flushPromises();

        expect(writeTextMock).toHaveBeenCalledTimes(1);
        expect(writeTextMock.mock.calls[0][0]).toContain(rawUtc);
    });

    it('renders inline ghost text at cursor, cycles with Alt+Arrows, dismisses on Esc/Enter/blur, and accepts Tab for labels and async describes', async () => {
        jest.useFakeTimers();

        const getObjectDescribeFn = jest.fn(async (name) => {
            if (name === 'Opportunity') {
                return {
                    name: 'Opportunity',
                    fields: [
                        { name: 'Id', label: 'Opportunity ID', type: 'id', filterable: true },
                        {
                            name: 'StageName',
                            label: 'Stage',
                            type: 'picklist',
                            filterable: true,
                            picklistValues: [{ value: 'Closed Won', label: 'Closed Won', active: true }]
                        },
                        { name: 'CloseDate', label: 'Close Date', type: 'date', filterable: true },
                        { name: 'CreatedDate', label: 'Created Date', type: 'datetime', filterable: true }
                    ]
                };
            }
            return {
                name: 'Account',
                fields: [
                    { name: 'Id', label: 'Account ID', type: 'id' },
                    { name: 'Name', label: 'Account Name', type: 'string' },
                    { name: 'CreatedDate', label: 'Created Date', type: 'datetime' }
                ]
            };
        });

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.allObjectsList = [
            { name: 'Account', label: 'Account', keyPrefix: '001' },
            { name: 'OpportunityLineItem', label: 'Opportunity Product', keyPrefix: '00k' }
        ];
        el.getObjectDescribeFn = getObjectDescribeFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.soql-editor');

        // 1. Typing at end of line renders inline ghost suffix + Tab indicator + label
        const q1 = 'SELECT Cre';
        editor.value = q1;
        editor.selectionStart = q1.length;
        editor.selectionEnd = q1.length;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(130);
        await flushPromises();

        const ghost1 = el.shadowRoot.querySelector('[data-role="inline-ghost"]');
        expect(ghost1).not.toBeNull();
        expect(ghost1.classList.contains('mode-inline')).toBe(true);
        expect(ghost1.querySelector('.soql-ghost-text').textContent).toBe('atedDate');
        expect(ghost1.querySelector('.soql-ghost-label').textContent).toBe('Created Date');
        expect(ghost1.querySelector('.soql-ghost-tab').textContent).toBe('Tab');

        // 2. Typing mid-line renders floating ghost chip below caret so trailing text is not covered
        const q2 = 'SELECT Id FROM Opportunity Pro';
        editor.value = q2;
        editor.selectionStart = q2.length;
        editor.selectionEnd = q2.length;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(130);
        await flushPromises();

        const ghostLabelMatch = el.shadowRoot.querySelector('[data-role="inline-ghost"]');
        expect(ghostLabelMatch.querySelector('.soql-ghost-text').textContent).toContain('OpportunityLineItem');

        // Tab accepts multi-word object label match -> OpportunityLineItem
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
        await flushPromises();
        expect(editor.value).toBe('SELECT Id FROM OpportunityLineItem');
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).toBeNull();

        // 3. Mid-line typing uses floating ghost mode; Alt+ArrowRight cycles; Escape hides; Ctrl+Space re-opens
        const qMid = 'SELECT Cre FROM Account';
        editor.value = qMid;
        editor.selectionStart = 'SELECT Cre'.length;
        editor.selectionEnd = 'SELECT Cre'.length;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(130);
        await flushPromises();

        const midGhost = el.shadowRoot.querySelector('[data-role="inline-ghost"]');
        expect(midGhost).not.toBeNull();
        expect(midGhost.classList.contains('mode-floating')).toBe(true);
        expect(midGhost.querySelector('.soql-ghost-text').textContent).toBe('CreatedDate');

        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        await flushPromises();
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).toBeNull();

        editor.dispatchEvent(
            new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, cancelable: true })
        );
        await flushPromises();
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).not.toBeNull();

        // Blur hides inline ghost
        editor.dispatchEvent(new CustomEvent('blur'));
        await flushPromises();
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).toBeNull();

        // 4. Tab mid-debounce on async SELECT describe waits for describe resolution and accepts top match
        const qAsync = 'SELECT Id, Close Da FROM Opportunity';
        editor.value = qAsync;
        editor.selectionStart = 'SELECT Id, Close Da'.length;
        editor.selectionEnd = 'SELECT Id, Close Da'.length;
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true }));
        await flushPromises(8);
        expect(editor.value).toBe('SELECT Id, CloseDate FROM Opportunity');

        // 5. Alt+ArrowRight cycles ghost suggestion and is NOT reset by subsequent keyup
        const qCycle = 'SELECT Id, C FROM Opportunity';
        editor.value = qCycle;
        editor.selectionStart = 'SELECT Id, C'.length;
        editor.selectionEnd = 'SELECT Id, C'.length;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(30);
        await flushPromises(6);

        const ghostBeforeCycle = el.shadowRoot.querySelector('[data-role="inline-ghost"]');
        expect(ghostBeforeCycle).not.toBeNull();
        const firstText = ghostBeforeCycle.querySelector('.soql-ghost-text').textContent;
        expect(ghostBeforeCycle.querySelector('.soql-ghost-count').textContent).toMatch(/^1\//);

        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, cancelable: true }));
        editor.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', altKey: true }));
        await flushPromises();
        const ghostAfterCycle = el.shadowRoot.querySelector('[data-role="inline-ghost"]');
        expect(ghostAfterCycle.querySelector('.soql-ghost-count').textContent).toMatch(/^2\//);
        expect(ghostAfterCycle.querySelector('.soql-ghost-text').textContent).not.toBe(firstText);

        // 6. Clearing the editor resets the detected object badge to (None)
        el.shadowRoot.querySelector('button[data-action="clear-soql"]').click();
        await flushPromises(6);
        expect(el.shadowRoot.querySelector('.type-badge').textContent).toBe('(None)');

        // 7. refreshAutocomplete syncs line/col indicator with end of query
        el.openQuery('SELECT Id FROM Account LIMIT 50');
        await flushPromises();
        await el.refreshAutocomplete();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.soql-line-col').textContent).toBe('Ln 1, Col 32');

        // 8. Clearing editor to empty suppresses inline ghost so placeholder is never overlapped
        const emptyCheckQuery = 'SELECT Id FROM Opportunity WHERE Cre';
        editor.value = emptyCheckQuery;
        editor.selectionStart = emptyCheckQuery.length;
        editor.selectionEnd = emptyCheckQuery.length;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(130);
        await flushPromises(6);
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).not.toBeNull();

        editor.value = '';
        editor.selectionStart = 0;
        editor.selectionEnd = 0;
        editor.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(130);
        await flushPromises(6);
        expect(el.shadowRoot.querySelector('[data-role="inline-ghost"]')).toBeNull();
    });

    it('delays inline loading banner for 200ms so quick responses do not flash and slow responses show inline spinner', async () => {
        jest.useFakeTimers();
        let resolveRequest;
        const restRequestFn = jest.fn(
            () =>
                new Promise((resolve) => {
                    resolveRequest = resolve;
                })
        );

        const el = createElement('c-sf-soql-workspace', { is: SfSoqlWorkspace });
        el.bridgeReady = true;
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const getRunBtn = () =>
            Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) => b.label === 'Run');

        // 1. Quick response (< 200ms): Run button disables immediately, banner stays hidden
        el.openQuery('SELECT Id, Name FROM Account LIMIT 1', { autoExecute: true });
        await flushPromises();

        expect(getRunBtn().disabled).toBe(true);
        expect(el.shadowRoot.querySelector('.oc-loading-inline')).toBeNull();
        expect(el.shadowRoot.querySelector('lightning-spinner')).toBeNull();

        jest.advanceTimersByTime(50);
        resolveRequest({
            durationMs: 45,
            body: {
                totalSize: 1,
                records: [{ attributes: { type: 'Account' }, Id: '0015g00000ABCDEAA5', Name: 'Fast Corp' }]
            }
        });
        await flushPromises();
        jest.advanceTimersByTime(250);
        await flushPromises();

        expect(el.shadowRoot.querySelector('.oc-loading-inline')).toBeNull();
        expect(getRunBtn().disabled).toBe(false);
        expect(el.shadowRoot.textContent).toContain('Fast Corp');

        // 2. Slow response (>= 200ms): inline banner with .oc-spinner appears after 200ms and clears on completion
        el.openQuery('SELECT Id, Name FROM Contact LIMIT 1', { autoExecute: true });
        await flushPromises();

        expect(el.shadowRoot.querySelector('.oc-loading-inline')).toBeNull();

        jest.advanceTimersByTime(200);
        await flushPromises();

        const loadingBanner = el.shadowRoot.querySelector('.oc-loading-inline');
        expect(loadingBanner).not.toBeNull();
        expect(loadingBanner.querySelector('.oc-spinner')).not.toBeNull();
        expect(el.shadowRoot.querySelector('lightning-spinner')).toBeNull();

        resolveRequest({
            durationMs: 320,
            body: {
                totalSize: 1,
                records: [{ attributes: { type: 'Contact' }, Id: '0035g00000ABCDEAA5', Name: 'Slow Contact' }]
            }
        });
        await flushPromises();

        expect(el.shadowRoot.querySelector('.oc-loading-inline')).toBeNull();
        expect(el.shadowRoot.textContent).toContain('Slow Contact');
    });
});
