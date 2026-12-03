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
});
