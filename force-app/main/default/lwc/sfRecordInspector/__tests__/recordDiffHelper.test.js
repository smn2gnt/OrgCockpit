import { computeRecordFieldDiff, selectDefaultDiffPair } from '../recordDiffHelper';

describe('recordDiffHelper', () => {
    it('selects focused or preferred record tab on Left and same-object peer on Right', () => {
        const tabs = [
            { recordId: '0015g0000000001AAA', objectApiName: 'Account', isFocused: false },
            { recordId: '0035g0000000002AAA', objectApiName: 'Contact', isFocused: false },
            { recordId: '0015g0000000003AAA', objectApiName: 'Account', isFocused: true }
        ];
        expect(selectDefaultDiffPair(tabs)).toEqual({
            leftId: '0015g0000000003AAA',
            rightId: '0015g0000000001AAA'
        });
        expect(selectDefaultDiffPair([], '0015g0000000009AAA')).toEqual({
            leftId: '0015g0000000009AAA',
            rightId: ''
        });
    });

    it('computes field-by-field diff for same-object and cross-object records with Id/Name first', () => {
        const describeA = {
            fields: [
                { name: 'Id', label: 'ID', type: 'id' },
                { name: 'Name', label: 'Account Name', type: 'string', length: 255 },
                { name: 'Tier__c', label: 'Tier', type: 'string', custom: true },
                { name: 'Empty__c', label: 'Empty', type: 'string', custom: true }
            ]
        };
        const describeB = {
            fields: [
                { name: 'Id', label: 'ID', type: 'id' },
                { name: 'Name', label: 'Contact Name', type: 'string', length: 255 },
                { name: 'Email', label: 'Email', type: 'email' },
                { name: 'Empty__c', label: 'Empty', type: 'string', custom: true }
            ]
        };

        const diff = computeRecordFieldDiff({
            recordA: {
                Id: '0015g0000000001AAA',
                Name: 'Acme Corp',
                Tier__c: 'Enterprise',
                Empty__c: null,
                attributes: { type: 'Account' }
            },
            recordB: {
                Id: '0035g0000000002AAA',
                Name: 'Acme Corp',
                Email: 'jane@acme.test',
                Empty__c: '',
                attributes: { type: 'Contact' }
            },
            describeA,
            describeB
        });

        expect(diff.summary).toEqual({
            totalFields: 5,
            changedCount: 1,
            sameCount: 2,
            onlyACount: 1,
            onlyBCount: 1
        });
        expect(diff.rows.map((r) => r.apiName)).toEqual(['Id', 'Name', 'Email', 'Empty__c', 'Tier__c']);
        expect(diff.rows[0].status).toBe('changed');
        expect(diff.rows[1].status).toBe('same');
        expect(diff.rows[2].status).toBe('onlyB');
        expect(diff.rows[3].isBothNull).toBe(true);
        expect(diff.rows[4].status).toBe('onlyA');
        expect(diff.rows[4].isCustom).toBe(true);
    });
});
