import { createElement } from 'lwc';
import SfMetadataExplorer from 'c/sfMetadataExplorer';

async function flushPromises(ticks = 6) {
    for (let i = 0; i < ticks; i++) {
        // eslint-disable-next-line no-await-in-loop
        await Promise.resolve();
    }
}

const CONTACT_DESCRIBE = {
    name: 'Contact',
    label: 'Contact',
    keyPrefix: '003',
    fields: [
        { name: 'Id', label: 'Contact ID', type: 'id', createable: false, updateable: false, nillable: false },
        {
            name: 'LastName',
            label: 'Last Name',
            type: 'string',
            length: 80,
            createable: true,
            updateable: true,
            nillable: false
        }
    ],
    childRelationships: [{ relationshipName: 'Cases', childSObject: 'Case', field: 'ContactId', cascadeDelete: false }],
    recordTypeInfos: [
        {
            name: 'Master',
            developerName: 'Master',
            recordTypeId: '012000000000000AAA',
            active: true,
            defaultRecordTypeMapping: true
        }
    ]
};

describe('c-sf-metadata-explorer', () => {
    afterEach(() => {
        jest.useRealTimers();
        while (document.body.firstChild) {
            document.body.removeChild(document.body.firstChild);
        }
    });

    it('describes selected objects and dispatches openquery and openimport events', async () => {
        const getObjectDescribeFn = jest.fn().mockResolvedValue(CONTACT_DESCRIBE);

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.bridgeReady = true;
        el.allObjectsList = [
            { name: 'Account', label: 'Account', keyPrefix: '001', custom: false },
            { name: 'Contact', label: 'Contact', keyPrefix: '003', custom: false }
        ];
        el.getObjectDescribeFn = getObjectDescribeFn;
        document.body.appendChild(el);
        await flushPromises();

        await el.selectObject('Contact');
        await flushPromises();

        expect(el.shadowRoot.textContent).toContain('LastName');

        const queryHandler = jest.fn();
        const importHandler = jest.fn();
        el.addEventListener('openquery', queryHandler);
        el.addEventListener('openimport', importHandler);

        const buttons = Array.from(el.shadowRoot.querySelectorAll('lightning-button'));
        buttons.find((b) => b.label === 'SOQL').click();
        const actionsMenu = el.shadowRoot.querySelector('c-sf-action-menu[data-action="metadata-actions-menu"]');
        actionsMenu.dispatchEvent(new CustomEvent('select', { detail: { id: 'open-import' } }));

        expect(queryHandler).toHaveBeenCalledTimes(1);
        expect(queryHandler.mock.calls[0][0].detail.query).toContain('FROM Contact');
        expect(importHandler).toHaveBeenCalledTimes(1);
        expect(importHandler.mock.calls[0][0].detail.objectName).toBe('Contact');
    });

    it('debounces object search over large catalogs, prioritizes prefix/keyPrefix matches, and filters Custom Only', async () => {
        jest.useFakeTimers();

        const largeCatalog = [
            { name: 'Account', label: 'Account', keyPrefix: '001', custom: false },
            { name: 'My_Account_Note__c', label: 'My Account Note', keyPrefix: 'a09', custom: true },
            { name: 'AccountHistory', label: 'Account History', keyPrefix: '017', custom: false },
            { name: 'Contact', label: 'Contact', keyPrefix: '003', custom: false }
        ];
        for (let i = 0; i < 1500; i++) {
            largeCatalog.push({
                name: `Custom_Item_${String(i).padStart(4, '0')}__c`,
                label: `Custom Item ${i}`,
                keyPrefix: `a${String(i % 90).padStart(2, '0')}`,
                custom: i % 2 === 0
            });
        }

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.bridgeReady = true;
        el.allObjectsList = largeCatalog;
        document.body.appendChild(el);
        await flushPromises();

        const searchInput = el.shadowRoot.querySelector('.object-search-input');
        expect(searchInput).not.toBeNull();

        // Initial render caps at 100 items
        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(100);

        // Rapid keystrokes should not recompute before debounce settles
        searchInput.value = 'A';
        searchInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(100);

        searchInput.value = 'Account';
        searchInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(100);

        // Snapshot mid-debounce still captures pending search term
        expect(el.getWorkspaceSnapshot().objectSearchTerm).toBe('Account');

        // Advance debounce timer -> filters to Account matches with prefix matches first
        jest.advanceTimersByTime(160);
        await flushPromises();

        let items = Array.from(el.shadowRoot.querySelectorAll('.sidebar-item')).map((n) => n.dataset.name);
        expect(items).toEqual(['Account', 'AccountHistory', 'My_Account_Note__c']);

        // Custom Only toggle narrows to custom objects immediately
        const customBtn = Array.from(el.shadowRoot.querySelectorAll('button.filter-chip')).find((b) =>
            b.textContent.includes('Custom Only')
        );
        customBtn.click();
        await flushPromises();
        items = Array.from(el.shadowRoot.querySelectorAll('.sidebar-item')).map((n) => n.dataset.name);
        expect(items).toEqual(['My_Account_Note__c']);

        // Uncheck Custom Only and press Enter for immediate search by keyPrefix
        customBtn.click();
        await flushPromises();
        searchInput.value = '003';
        searchInput.dispatchEvent(new CustomEvent('input'));
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await flushPromises();
        items = Array.from(el.shadowRoot.querySelectorAll('.sidebar-item')).map((n) => n.dataset.name);
        expect(items[0]).toBe('Contact');
        expect(items).toContain('Custom_Item_0003__c');

        // Clearing search to '' applies immediately without waiting for debounce
        searchInput.value = '';
        searchInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(100);
    });

    it('paginates large object catalogs with Show more button and accurate count label', async () => {
        const catalog = [];
        for (let i = 0; i < 1500; i++) {
            catalog.push({
                name: `Obj_${String(i).padStart(4, '0')}__c`,
                label: `Object ${i}`,
                keyPrefix: '',
                custom: true
            });
        }

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.allObjectsList = catalog;
        document.body.appendChild(el);
        await flushPromises();

        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(100);
        expect(el.shadowRoot.textContent).toContain('Showing 100 of 1500 objects');

        const moreBtn = el.shadowRoot.querySelector('.sidebar-more-btn');
        expect(moreBtn).not.toBeNull();
        expect(moreBtn.textContent).toContain('Show 100 more (1400 remaining)');

        moreBtn.click();
        await flushPromises();

        expect(el.shadowRoot.querySelectorAll('.sidebar-item').length).toBe(200);
        expect(el.shadowRoot.textContent).toContain('Showing 200 of 1500 objects');
    });

    it('restores workspace snapshot inputs, debounces field filtering, and preserves filter across sub-tabs', async () => {
        jest.useFakeTimers();
        const getObjectDescribeFn = jest.fn().mockResolvedValue(CONTACT_DESCRIBE);

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.bridgeReady = true;
        el.allObjectsList = [
            { name: 'Account', label: 'Account', keyPrefix: '001', custom: false },
            { name: 'Contact', label: 'Contact', keyPrefix: '003', custom: false }
        ];
        el.getObjectDescribeFn = getObjectDescribeFn;
        document.body.appendChild(el);
        await flushPromises();

        el.restoreWorkspaceSnapshot({
            selectedMetaObjectName: 'Contact',
            objectSearchTerm: 'Con',
            objCustomOnly: false,
            metaSubTab: 'fields',
            metaFieldFilter: 'Last'
        });
        await flushPromises();

        const objInput = el.shadowRoot.querySelector('.object-search-input');
        const fieldInput = el.shadowRoot.querySelector('.meta-field-filter-input');
        expect(objInput.value).toBe('Con');
        expect(fieldInput.value).toBe('Last');

        const visibleItems = Array.from(el.shadowRoot.querySelectorAll('.sidebar-item')).map((n) => n.dataset.name);
        expect(visibleItems).toEqual(['Contact']);

        const rows = Array.from(el.shadowRoot.querySelectorAll('tbody tr'));
        expect(rows.length).toBe(1);
        expect(rows[0].textContent).toContain('LastName');

        // Switch away to Child Relationships and back to Fields -> field filter input retains value
        const childrenTab = Array.from(el.shadowRoot.querySelectorAll('button.oc-seg-item')).find((b) =>
            b.textContent.includes('Child Rels')
        );
        childrenTab.click();
        await flushPromises();
        expect(el.shadowRoot.querySelector('.meta-field-filter-input')).toBeNull();

        const fieldsTab = Array.from(el.shadowRoot.querySelectorAll('button.oc-seg-item')).find((b) =>
            b.textContent.includes('Fields')
        );
        fieldsTab.click();
        await flushPromises();

        const remountedFieldInput = el.shadowRoot.querySelector('.meta-field-filter-input');
        expect(remountedFieldInput).not.toBeNull();
        expect(remountedFieldInput.value).toBe('Last');

        // Typing into field filter debounces before updating table rows
        remountedFieldInput.value = 'Id';
        remountedFieldInput.dispatchEvent(new CustomEvent('input'));
        await flushPromises();
        expect(el.getWorkspaceSnapshot().metaFieldFilter).toBe('Id');
        expect(el.shadowRoot.querySelectorAll('tbody tr').length).toBe(1);
        expect(el.shadowRoot.querySelector('tbody tr').textContent).toContain('LastName');

        jest.advanceTimersByTime(160);
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('tbody tr').length).toBe(1);
        expect(el.shadowRoot.querySelector('tbody tr').textContent).toContain('Contact ID');
    });

    it('handles null or malformed entries in allObjectsList gracefully during search', async () => {
        jest.useFakeTimers();

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.allObjectsList = [
            null,
            undefined,
            {},
            { label: 'Missing Name' },
            { name: 'Account', label: '', keyPrefix: null }
        ];
        document.body.appendChild(el);
        await flushPromises();

        const searchInput = el.shadowRoot.querySelector('.object-search-input');
        searchInput.value = 'acc';
        searchInput.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(160);
        await flushPromises();

        const items = Array.from(el.shadowRoot.querySelectorAll('.sidebar-item')).map((n) => n.dataset.name);
        expect(items).toEqual(['Account']);

        searchInput.value = 'zzznomatch';
        searchInput.dispatchEvent(new CustomEvent('input'));
        jest.advanceTimersByTime(160);
        await flushPromises();
        expect(el.shadowRoot.querySelector('.sidebar-empty')).not.toBeNull();
        expect(el.shadowRoot.textContent).toContain('No matching objects found.');
    });

    it('supports Formula Playground sub-tab and Test in Playground button on formula fields', async () => {
        const describeWithFormula = {
            ...CONTACT_DESCRIBE,
            fields: [
                ...CONTACT_DESCRIBE.fields,
                {
                    name: 'Full_Name__c',
                    label: 'Full Name',
                    type: 'string',
                    custom: true,
                    calculated: true,
                    calculatedFormula: 'LastName & ", " & FirstName'
                }
            ]
        };
        const evaluateFormulaFn = jest.fn(async () =>
            JSON.stringify({
                valid: true,
                objectApiName: 'Contact',
                returnType: 'STRING',
                autoDetected: true,
                referencedFields: ['FirstName', 'LastName'],
                referencedFieldMeta: [
                    { apiName: 'FirstName', label: 'First Name', type: 'string' },
                    { apiName: 'LastName', label: 'Last Name', type: 'string' }
                ],
                rows: [
                    {
                        recordId: '003000000000001AAA',
                        displayName: 'Ada Lovelace',
                        referencedValues: { FirstName: 'Ada', LastName: 'Lovelace' },
                        value: 'Lovelace, Ada',
                        formattedValue: 'Lovelace, Ada',
                        isNull: false,
                        error: ''
                    }
                ],
                summary: {
                    evaluatedCount: 1,
                    nullCount: 0,
                    errorCount: 0,
                    durationMs: 11,
                    cpuTimeMs: 5,
                    queriesUsed: 1
                }
            })
        );

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.allObjectsList = [{ name: 'Contact', label: 'Contact', keyPrefix: '003' }];
        el.getObjectDescribeFn = jest.fn().mockResolvedValue(describeWithFormula);
        el.evaluateFormulaFn = evaluateFormulaFn;
        document.body.appendChild(el);
        await flushPromises();

        await el.selectObject('Contact');
        await flushPromises(8);

        const testBtn = el.shadowRoot.querySelector('button.meta-test-fx-btn');
        expect(testBtn).not.toBeNull();
        testBtn.click();
        await flushPromises(10);

        expect(evaluateFormulaFn).toHaveBeenCalledTimes(1);
        const pg = el.shadowRoot.querySelector('c-sf-formula-playground');
        expect(pg).not.toBeNull();
        expect(pg.shadowRoot.textContent).toContain('Lovelace, Ada');
    });

    it('supports getObjectsCatalogFn + objectsCatalogVersion and progressively paginates large field tables', async () => {
        const manyFields = [];
        for (let i = 0; i < 230; i++) {
            manyFields.push({
                name: `Field_${String(i).padStart(3, '0')}__c`,
                label: `Field ${i}`,
                type: 'string',
                length: 50,
                createable: true,
                updateable: true,
                nillable: true
            });
        }
        const catalog = [
            {
                name: 'Account',
                label: 'Account',
                keyPrefix: '001',
                custom: false,
                _nameLower: 'account',
                _labelLower: 'account',
                _prefixLower: '001'
            },
            {
                name: 'Big_Object__c',
                label: 'Big Object',
                keyPrefix: 'a0B',
                custom: true,
                _nameLower: 'big_object__c',
                _labelLower: 'big object',
                _prefixLower: 'a0b'
            }
        ];

        const el = createElement('c-sf-metadata-explorer', { is: SfMetadataExplorer });
        el.bridgeReady = true;
        el.isActiveTab = true;
        el.getObjectsCatalogFn = () => catalog;
        el.objectsCatalogVersion = 1;
        el.getObjectDescribeFn = jest.fn().mockResolvedValue({
            name: 'Account',
            label: 'Account',
            keyPrefix: '001',
            fields: manyFields,
            childRelationships: [],
            recordTypeInfos: []
        });
        document.body.appendChild(el);
        await flushPromises(10);

        // Object sidebar shows both objects from callback provider
        expect(el.shadowRoot.querySelectorAll('.sidebar-item')).toHaveLength(2);

        // Initially only 100 fields are rendered in the table, with a Show more button
        expect(el.shadowRoot.querySelectorAll('tbody tr')).toHaveLength(100);
        const showMoreFieldsBtn = Array.from(el.shadowRoot.querySelectorAll('button.sidebar-more-btn')).find((b) =>
            b.textContent.includes('more fields')
        );
        expect(showMoreFieldsBtn).toBeDefined();
        expect(showMoreFieldsBtn.textContent).toContain('Show 100 more fields (130 remaining)');

        showMoreFieldsBtn.click();
        await flushPromises();
        expect(el.shadowRoot.querySelectorAll('tbody tr')).toHaveLength(200);
    });
});
