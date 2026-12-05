import { createElement } from 'lwc';
import { RefreshEventName } from 'lightning/refresh';
import SfDataImport from 'c/sfDataImport';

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
        { name: 'Id', label: 'Account ID', type: 'id', createable: false, updateable: false, idLookup: true },
        { name: 'Name', label: 'Account Name', type: 'string', createable: true, updateable: true, nillable: false },
        {
            name: 'Industry',
            label: 'Industry',
            type: 'picklist',
            createable: true,
            updateable: true,
            nillable: true,
            picklistValues: [{ value: 'Technology', label: 'Technology', active: true }]
        }
    ]
};

describe('c-sf-data-import', () => {
    afterEach(() => {
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('blocks execution in readOnlyMode and invokes confirmWriteFn before running import', async () => {
        const restRequestFn = jest.fn().mockResolvedValue({
            body: [{ id: '0015g00000ABCDEAA5', success: true }]
        });
        const confirmWriteFn = jest.fn().mockResolvedValue(true);

        const el = createElement('c-sf-data-import', { is: SfDataImport });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.readOnlyMode = true;
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        el.confirmWriteFn = confirmWriteFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Name,Industry\nAcme,Technology';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const findRunBtn = () =>
            Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
                String(b.label || '').startsWith('Run ')
            );

        expect(el.shadowRoot.textContent).toContain('Safe Mode (Read-Only) is active');
        expect(findRunBtn().disabled).toBe(true);

        // Unlock Safe Mode and execute
        el.readOnlyMode = false;
        await flushPromises();

        expect(findRunBtn().disabled).toBe(false);
        findRunBtn().click();
        await flushPromises(10);

        expect(confirmWriteFn).toHaveBeenCalledWith({
            operationType: 'import_insert',
            objectName: 'Account',
            recordCount: 1
        });
        expect(restRequestFn).toHaveBeenCalledWith(
            '/composite/sobjects',
            'POST',
            expect.objectContaining({
                records: [expect.objectContaining({ Name: 'Acme', Industry: 'Technology' })]
            }),
            'json',
            undefined
        );
        expect(el.shadowRoot.textContent).toContain('0015g00000ABCDEAA5');
    });

    it('dispatches RefreshEvent only when succeeded import rows include activeRecordId', async () => {
        const restRequestFn = jest.fn().mockResolvedValue({
            body: [{ id: '0015g00000ABCDEAA5', success: true }]
        });

        const el = createElement('c-sf-data-import', { is: SfDataImport });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.readOnlyMode = false;
        el.activeRecordId = '0015g00000ABCDEAA5';
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.restRequestFn = restRequestFn;
        document.body.appendChild(el);
        await flushPromises();

        const refreshHandler = jest.fn();
        const modifiedHandler = jest.fn();
        el.addEventListener(RefreshEventName, refreshHandler);
        el.addEventListener('recordsmodified', modifiedHandler);

        const editor = el.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Name,Industry\nAcme,Technology';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const findRunBtn = () =>
            Array.from(el.shadowRoot.querySelectorAll('lightning-button')).find((b) =>
                String(b.label || '').startsWith('Run ')
            );

        findRunBtn().click();
        await flushPromises(10);

        expect(refreshHandler).toHaveBeenCalledTimes(1);
        expect(modifiedHandler).toHaveBeenCalledTimes(1);
        expect(modifiedHandler.mock.calls[0][0].detail).toMatchObject({
            recordIds: ['0015g00000ABCDEAA5'],
            affectedActiveRecord: true,
            source: 'import'
        });

        // Different activeRecordId should not trigger RefreshEvent, though recordsmodified still fires
        el.activeRecordId = '0015g00000OTHERAA1';
        findRunBtn().click();
        await flushPromises(10);

        expect(refreshHandler).toHaveBeenCalledTimes(1);
        expect(modifiedHandler).toHaveBeenCalledTimes(2);
        expect(modifiedHandler.mock.calls[1][0].detail.affectedActiveRecord).toBe(false);
    });

    it('suppresses premature empty-state validation banners and renders structured callouts once rows are loaded', async () => {
        const el = createElement('c-sf-data-import', { is: SfDataImport });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.readOnlyMode = false;
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        document.body.appendChild(el);
        await flushPromises();

        // Empty state: calm inline hint instead of red error or unmapped-field warning banners
        expect(el.shadowRoot.querySelector('.error-banner')).toBeNull();
        expect(el.shadowRoot.querySelector('.warn-banner')).toBeNull();
        const emptyHint = el.shadowRoot.querySelector('.import-empty-hint');
        expect(emptyHint).not.toBeNull();
        expect(emptyHint.textContent).toContain('Paste or upload rows above');

        // Paste rows missing required Name field -> structured warning list renders without pipe separator
        const editor = el.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Industry\nTechnology';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        expect(el.shadowRoot.querySelector('.import-empty-hint')).toBeNull();
        const warnCallout = el.shadowRoot.querySelector('.warn-banner.preflight-callout');
        expect(warnCallout).not.toBeNull();
        expect(warnCallout.querySelector('.callout-list li').textContent).toContain(
            'Required createable field(s) not mapped: Name'
        );
    });

    it('simulates prepared Data Import batch rows via Savepoint dry-run and renders batch simulation drawer', async () => {
        const simulateDmlFn = jest.fn(async () =>
            JSON.stringify({
                rolledBack: true,
                operation: 'insert',
                objectApiName: 'Account',
                durationMs: 25,
                summary: {
                    total: 2,
                    succeeded: 2,
                    failed: 0,
                    changedRecordCount: 2,
                    totalFieldChanges: 2,
                    automationChanges: 0,
                    formulaChanges: 0
                },
                limits: {
                    queries: { used: 1, max: 100, pct: 1 },
                    queryRows: { used: 0, max: 50000, pct: 0 },
                    dmlStatements: { used: 1, max: 150, pct: 0.7 },
                    dmlRows: { used: 2, max: 10000, pct: 0 },
                    cpuTimeMs: { used: 15, max: 10000, pct: 0.2 },
                    heapSizeBytes: { used: 2048, max: 6291456, pct: 0 }
                },
                sideEffectWarnings: [{ severity: 'advisory', message: 'Rolled back via Savepoint.' }],
                rows: [
                    { rowNumber: 1, recordId: '0015g0000000001AA1', success: true, action: 'Created', diffs: [] },
                    { rowNumber: 2, recordId: '0015g0000000002AA2', success: true, action: 'Created', diffs: [] }
                ]
            })
        );

        const el = createElement('c-sf-data-import', { is: SfDataImport });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.readOnlyMode = true; // Dry-run simulation still works in non-Production readOnlyMode
        el.allObjectsList = [{ name: 'Account', label: 'Account', keyPrefix: '001' }];
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(ACCOUNT_DESCRIBE);
        el.simulateDmlFn = simulateDmlFn;
        document.body.appendChild(el);
        await flushPromises();

        const editor = el.shadowRoot.querySelector('textarea.import-data-editor');
        editor.value = 'Name,Industry\nAcme One,Technology\nAcme Two,Technology';
        editor.dispatchEvent(new CustomEvent('input'));
        await flushPromises();

        const simBtn = el.shadowRoot.querySelector('lightning-button[data-action="simulate-import"]');
        expect(simBtn).not.toBeNull();
        expect(simBtn.disabled).toBe(false);
        simBtn.click();
        await flushPromises(10);

        expect(simulateDmlFn).toHaveBeenCalledTimes(1);
        const simReq = JSON.parse(simulateDmlFn.mock.calls[0][0].requestJson);
        expect(simReq.operation).toBe('insert');
        expect(simReq.records).toHaveLength(2);

        const drawer = el.shadowRoot.querySelector('c-sf-simulation-drawer');
        expect(drawer).not.toBeNull();
        expect(drawer.shadowRoot.textContent).toContain('ROLLED BACK');
        expect(drawer.shadowRoot.textContent).toContain('0015g0000000001AA1');
    });
});
