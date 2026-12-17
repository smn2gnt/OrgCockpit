import { buildCloneDraftValues, buildCloneInsertPayload, isFieldCloneable } from '../recordCloneHelper';

describe('recordCloneHelper', () => {
    it('isFieldCloneable excludes non-createable, system, formula, auto-number, and compound/base64 fields', () => {
        expect(isFieldCloneable(null)).toBe(false);
        expect(isFieldCloneable({ apiName: 'Id', isCreateable: true, type: 'id' })).toBe(false);
        expect(isFieldCloneable({ apiName: 'CreatedDate', isCreateable: true, type: 'datetime' })).toBe(false);
        expect(isFieldCloneable({ apiName: 'SystemModstamp', isCreateable: true, type: 'datetime' })).toBe(false);
        expect(isFieldCloneable({ apiName: 'ReadOnly__c', isCreateable: false, type: 'string' })).toBe(false);
        expect(
            isFieldCloneable({ apiName: 'Formula__c', isCreateable: true, isCalculated: true, type: 'string' })
        ).toBe(false);
        expect(isFieldCloneable({ apiName: 'Auto__c', isCreateable: true, isAutoNumber: true, type: 'string' })).toBe(
            false
        );
        expect(isFieldCloneable({ apiName: 'BillingAddress', isCreateable: true, type: 'address' })).toBe(false);
        expect(isFieldCloneable({ apiName: 'Geo__c', isCreateable: true, type: 'location' })).toBe(false);
        expect(isFieldCloneable({ apiName: 'Body', isCreateable: true, type: 'base64' })).toBe(false);

        expect(isFieldCloneable({ apiName: 'Name', isCreateable: true, type: 'string' })).toBe(true);
        expect(isFieldCloneable({ apiName: 'Active__c', isCreateable: true, type: 'boolean' })).toBe(true);
    });

    it('buildCloneDraftValues copies createable values, preserves false/0, applies overrides, and clears unique fields', () => {
        const fields = [
            { apiName: 'Id', isCreateable: false, type: 'id', rawValue: '001000000000001AAA' },
            { apiName: 'Name', isCreateable: true, type: 'string', rawValue: 'Acme Corp' },
            { apiName: 'ExternalId__c', isCreateable: true, isUnique: true, type: 'string', rawValue: 'EXT-100' },
            { apiName: 'Active__c', isCreateable: true, isBoolean: true, type: 'boolean', rawValue: false },
            { apiName: 'Employees__c', isCreateable: true, type: 'int', rawValue: 0 },
            { apiName: 'EmptyFlag__c', isCreateable: true, isBoolean: true, type: 'boolean', rawValue: null }
        ];

        const result = buildCloneDraftValues(fields, { Name: 'Acme Override' });
        expect(result.cloneableCount).toBe(5);
        expect(result.clearedUniqueFields).toEqual(['ExternalId__c']);
        expect(result.draftValues).toEqual({
            Name: 'Acme Override',
            ExternalId__c: '',
            Active__c: false,
            Employees__c: 0,
            EmptyFlag__c: false
        });

        const keepUnique = buildCloneDraftValues(fields, {}, { clearUniqueFields: false });
        expect(keepUnique.clearedUniqueFields).toEqual([]);
        expect(keepUnique.draftValues.ExternalId__c).toBe('EXT-100');
    });

    it('buildCloneInsertPayload coerces values, omits null/empty, preserves false and 0, and ignores non-createable fields', () => {
        const fields = [
            { apiName: 'Id', isCreateable: false, type: 'id' },
            { apiName: 'Name', isCreateable: true, type: 'string' },
            { apiName: 'ExternalId__c', isCreateable: true, type: 'string' },
            { apiName: 'Count__c', isCreateable: true, type: 'int' },
            { apiName: 'Amount__c', isCreateable: true, type: 'currency' },
            { apiName: 'Active__c', isCreateable: true, type: 'boolean' },
            { apiName: 'ZeroInt__c', isCreateable: true, type: 'int' },
            { apiName: 'Optional__c', isCreateable: true, type: 'string' }
        ];

        const payload = buildCloneInsertPayload(fields, {
            Id: '001000000000001AAA',
            Name: 'Cloned Account',
            ExternalId__c: '',
            Count__c: '42',
            Amount__c: '19.95',
            Active__c: false,
            ZeroInt__c: '0',
            Optional__c: null
        });

        expect(payload).toEqual({
            Name: 'Cloned Account',
            Count__c: 42,
            Amount__c: 19.95,
            Active__c: false,
            ZeroInt__c: 0
        });
    });
});
