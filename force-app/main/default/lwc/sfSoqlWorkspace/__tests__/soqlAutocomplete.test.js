import { updateSoqlAutocomplete } from '../soqlAutocomplete';

const ALL_OBJECTS = [
    { name: 'Account', label: 'Account', keyPrefix: '001' },
    { name: 'Contact', label: 'Contact', keyPrefix: '003' },
    { name: 'Opportunity', label: 'Opportunity', keyPrefix: '006' }
];

const DESCRIBES = {
    Account: {
        name: 'Account',
        fields: [
            { name: 'Id', label: 'Account ID', type: 'id', filterable: true, sortable: true, groupable: true },
            { name: 'Name', label: 'Account Name', type: 'string', filterable: true, sortable: true, groupable: true },
            {
                name: 'Industry',
                label: 'Industry',
                type: 'picklist',
                nillable: true,
                filterable: true,
                picklistValues: [
                    { value: 'Energy', label: 'Energy', active: true },
                    { value: 'Technology', label: 'Technology', active: true },
                    { value: 'Legacy', label: 'Legacy', active: false }
                ]
            },
            {
                name: 'OwnerId',
                label: 'Owner ID',
                type: 'reference',
                referenceTo: ['User'],
                relationshipName: 'Owner',
                filterable: true
            }
        ],
        childRelationships: [{ relationshipName: 'Contacts', childSObject: 'Contact', field: 'AccountId' }],
        recordTypeInfos: [
            {
                name: 'Enterprise',
                developerName: 'Enterprise_RT',
                recordTypeId: '012000000000001AAA',
                active: true,
                defaultRecordTypeMapping: true
            }
        ]
    },
    Contact: {
        name: 'Contact',
        fields: [
            { name: 'Id', label: 'Contact ID', type: 'id', filterable: true },
            { name: 'LastName', label: 'Last Name', type: 'string', filterable: true },
            {
                name: 'AccountId',
                label: 'Account ID',
                type: 'reference',
                referenceTo: ['Account'],
                relationshipName: 'Account',
                filterable: true
            }
        ],
        childRelationships: [],
        recordTypeInfos: []
    },
    Opportunity: {
        name: 'Opportunity',
        fields: [
            { name: 'Id', label: 'Opportunity ID', type: 'id', filterable: true },
            {
                name: 'StageName',
                label: 'Stage',
                type: 'picklist',
                nillable: false,
                filterable: true,
                picklistValues: [
                    { value: 'Prospecting', label: 'Prospecting', active: true },
                    { value: 'Closed Won', label: 'Closed Won', active: true }
                ]
            },
            { name: 'IsClosed', label: 'Closed', type: 'boolean', filterable: true },
            { name: 'CloseDate', label: 'Close Date', type: 'date', filterable: true },
            { name: 'Amount', label: 'Amount', type: 'currency', filterable: true, sortable: true }
        ],
        childRelationships: [],
        recordTypeInfos: []
    },
    User: {
        name: 'User',
        fields: [
            { name: 'Id', label: 'User ID', type: 'id', filterable: true },
            { name: 'Username', label: 'Username', type: 'string', filterable: true }
        ],
        childRelationships: [],
        recordTypeInfos: []
    }
};

async function runAutocomplete(soql, cursorPos = soql.length) {
    const state = {
        detectedFromObject: '',
        autocompleteToken: '',
        autocompleteContextTitle: '',
        autocompleteSuggestions: []
    };

    await updateSoqlAutocomplete(soql, cursorPos, cursorPos, {
        allObjectsList: ALL_OBJECTS,
        currentUser: { id: '005000000000001AAA', username: 'dev@example.com' },
        getObjectDescribe: async (name) => DESCRIBES[name] || null,
        isCurrent: () => true,
        updateState: (patch) => Object.assign(state, patch)
    });

    return state;
}

describe('soqlAutocomplete', () => {
    it('suggests SObjects after FROM and child relationships inside subquery FROM', async () => {
        const outer = await runAutocomplete('SELECT Id FROM Opp');
        expect(outer.autocompleteContextTitle).toContain('SObject Suggestions');
        expect(outer.autocompleteSuggestions.map((s) => s.insertValue)).toContain('Opportunity');

        const query = 'SELECT Id, (SELECT Id FROM Con) FROM Account';
        const subPos = query.indexOf(') FROM Account');
        const sub = await runAutocomplete(query, subPos);
        expect(sub.autocompleteContextTitle).toContain('Child Relationships');
        expect(sub.autocompleteSuggestions.map((s) => s.insertValue)).toEqual(['Contacts']);
    });

    it('suggests SELECT fields, parent relationships, child subqueries, and dot traversal', async () => {
        const selectState = await runAutocomplete('SELECT Ow FROM Account', 'SELECT Ow'.length);
        const inserts = selectState.autocompleteSuggestions.map((s) => s.insertValue);
        expect(inserts).toContain('OwnerId');
        expect(inserts).toContain('Owner.Name');

        const dotQuery = 'SELECT Account.Ind FROM Contact';
        const dotPos = dotQuery.indexOf(' FROM Contact');
        const dotState = await runAutocomplete(dotQuery, dotPos);
        expect(dotState.autocompleteContextTitle).toContain('Account.');
        expect(dotState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('Account.Industry');
    });

    it('suggests type-specific WHERE operators and picklist/boolean/date/RecordType/User values', async () => {
        const opState = await runAutocomplete('SELECT Id FROM Opportunity WHERE IsClosed ');
        expect(opState.autocompleteSuggestions.map((s) => s.insertValue)).toEqual(['= true', '= false', '!= true']);

        const pickState = await runAutocomplete('SELECT Id FROM Account WHERE Industry = ');
        const pickValues = pickState.autocompleteSuggestions.map((s) => s.insertValue);
        expect(pickValues.indexOf("'Energy'")).toBeLessThan(pickValues.indexOf("'Legacy'"));
        expect(pickValues).toContain('null');

        const dateState = await runAutocomplete('SELECT Id FROM Opportunity WHERE CloseDate = ');
        expect(dateState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('TODAY');
        expect(dateState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('LAST_N_DAYS:30');

        const rtState = await runAutocomplete('SELECT Id FROM Account WHERE RecordType.DeveloperName = ');
        expect(rtState.autocompleteSuggestions.map((s) => s.insertValue)).toEqual(["'Enterprise_RT'"]);

        const userState = await runAutocomplete('SELECT Id FROM Account WHERE OwnerId = ');
        expect(userState.autocompleteSuggestions.map((s) => s.insertValue)).toContain("'005000000000001AAA'");
    });

    it('handles IN list continuation, LIKE patterns, post-value clauses, ORDER BY, and LIMIT', async () => {
        const inState = await runAutocomplete("SELECT Id FROM Opportunity WHERE StageName IN ('Closed Won'");
        expect(inState.autocompleteSuggestions[0].listNeedsComma).toBe(true);

        const likeState = await runAutocomplete('SELECT Id FROM Account WHERE Name LIKE ');
        expect(likeState.autocompleteSuggestions.map((s) => s.insertValue)).toEqual(["'%%'", "'%'"]);

        const nextState = await runAutocomplete("SELECT Id FROM Opportunity WHERE StageName = 'Closed Won' ");
        expect(nextState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('AND ');
        expect(nextState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('ORDER BY ');

        const orderDirState = await runAutocomplete('SELECT Id FROM Opportunity ORDER BY Amount ');
        expect(orderDirState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('DESC');

        const limitState = await runAutocomplete('SELECT Id FROM Account LIMIT ');
        expect(limitState.autocompleteSuggestions.map((s) => s.insertValue)).toContain('200');
    });

    it('prioritizes prefix and keyPrefix matches after FROM and handles pre-indexed or malformed entries safely', async () => {
        const state = {
            detectedFromObject: '',
            autocompleteToken: '',
            autocompleteContextTitle: '',
            autocompleteSuggestions: []
        };
        const indexedObjects = [
            null,
            undefined,
            {},
            {
                name: 'My_Account_Note__c',
                label: 'My Account Note',
                keyPrefix: 'a09',
                _nameLower: 'my_account_note__c',
                _labelLower: 'my account note',
                _prefixLower: 'a09'
            },
            {
                name: 'Account',
                label: '',
                keyPrefix: '001',
                _nameLower: 'account',
                _labelLower: '',
                _prefixLower: '001'
            },
            { name: 'AccountHistory', label: 'Account History', keyPrefix: '017' }
        ];

        await updateSoqlAutocomplete('SELECT Id FROM Acc', 'SELECT Id FROM Acc'.length, 'SELECT Id FROM Acc'.length, {
            allObjectsList: indexedObjects,
            currentUser: { id: '005000000000001AAA', username: 'dev@example.com' },
            getObjectDescribe: async () => null,
            isCurrent: () => true,
            updateState: (patch) => Object.assign(state, patch)
        });

        expect(state.autocompleteSuggestions.map((s) => s.insertValue)).toEqual([
            'Account',
            'AccountHistory',
            'My_Account_Note__c'
        ]);

        await updateSoqlAutocomplete('SELECT Id FROM 001', 'SELECT Id FROM 001'.length, 'SELECT Id FROM 001'.length, {
            allObjectsList: indexedObjects,
            currentUser: { id: '005000000000001AAA', username: 'dev@example.com' },
            getObjectDescribe: async () => null,
            isCurrent: () => true,
            updateState: (patch) => Object.assign(state, patch)
        });

        expect(state.autocompleteSuggestions.map((s) => s.insertValue)).toEqual(['Account']);
    });
});
