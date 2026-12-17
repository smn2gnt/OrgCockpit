import {
    extractFromObject,
    formatSoqlStringLiteral,
    getSoqlAutocompleteScope,
    maskQuotedStrings,
    readSoqlProjection,
    replaceFieldsAll,
    splitTopLevelSelectFields
} from '../soqlSyntax';

describe('soqlSyntax', () => {
    describe('extractFromObject', () => {
        it('extracts the outermost FROM object and ignores subquery FROM clauses', () => {
            const soql = 'SELECT Id, (SELECT Id, LastName FROM Contacts), Name FROM Account WHERE Name != null';
            expect(extractFromObject(soql)).toBe('Account');
        });

        it('handles multiline and case-insensitive queries', () => {
            const soql = 'select\n  Id,\n  Name\nfrom\n  Custom_Record__c\nlimit 25';
            expect(extractFromObject(soql)).toBe('Custom_Record__c');
        });

        it('returns empty string for empty or incomplete queries', () => {
            expect(extractFromObject('')).toBe('');
            expect(extractFromObject('SELECT Id, Name')).toBe('');
        });
    });

    describe('maskQuotedStrings', () => {
        it('preserves string length while masking keywords and escaped quotes inside literals', () => {
            const input = "SELECT Id FROM Account WHERE Name = 'O\\'Brien FROM Contact'";
            const masked = maskQuotedStrings(input);
            expect(masked).toHaveLength(input.length);
            expect(masked).not.toContain('FROM Contact');
            expect(masked).toContain('SELECT Id FROM Account WHERE Name =');
        });
    });

    describe('formatSoqlStringLiteral', () => {
        it('escapes backslashes and single quotes for SOQL literals', () => {
            expect(formatSoqlStringLiteral("O'Reilly\\Corp")).toBe("'O\\'Reilly\\\\Corp'");
        });
    });

    describe('splitTopLevelSelectFields', () => {
        it('splits top-level fields without splitting subqueries or function arguments', () => {
            const selectPart =
                'Id, Name, (SELECT Id, Email FROM Contacts), FORMAT(CreatedDate), COALESCE(Type, Industry)';
            expect(splitTopLevelSelectFields(selectPart)).toEqual([
                'Id',
                'Name',
                '(SELECT Id, Email FROM Contacts)',
                'FORMAT(CreatedDate)',
                'COALESCE(Type, Industry)'
            ]);
        });
    });

    describe('readSoqlProjection & replaceFieldsAll', () => {
        it('detects FIELDS(ALL) and expands without duplicating existing fields', () => {
            const query = 'SELECT Id, Name, FIELDS(ALL) FROM Account WHERE Name != null';
            const projection = readSoqlProjection(query);
            expect(projection).not.toBeNull();
            expect(projection.objectName).toBe('Account');
            expect(projection.fieldsAll).toHaveLength(1);

            const expanded = replaceFieldsAll(query, projection, ['id', 'Name', 'Industry', 'Type']);
            expect(expanded).toBe('SELECT Id, Name, Industry, Type FROM Account WHERE Name != null');
        });

        it('throws when FIELDS(ALL) is missing or yields no new fields', () => {
            const noMacroQuery = 'SELECT Id, Name FROM Account';
            const noMacroProj = readSoqlProjection(noMacroQuery);
            expect(() => replaceFieldsAll(noMacroQuery, noMacroProj, ['Industry'])).toThrow(
                'This SELECT list cannot be expanded automatically.'
            );

            const oneFieldQuery = 'SELECT Id, FIELDS(ALL) FROM Account';
            const oneFieldProj = readSoqlProjection(oneFieldQuery);
            expect(() => replaceFieldsAll(oneFieldQuery, oneFieldProj, ['Id'])).toThrow(
                'This SELECT list cannot be expanded automatically.'
            );
        });
    });

    describe('getSoqlAutocompleteScope', () => {
        it('identifies child relationship subquery scope and preserves cursor offsets', () => {
            const query = 'SELECT Id, (SELECT Id,  FROM Contacts) FROM Account';
            const cursorPos = query.indexOf(' FROM Contacts');
            const { scope, rootObject, maskedBefore } = getSoqlAutocompleteScope(maskQuotedStrings(query), cursorPos);

            expect(scope.isChildRelationship).toBe(true);
            expect(scope.sourceName).toBe('Contacts');
            expect(rootObject).toBe('Account');
            expect(maskedBefore).toHaveLength(cursorPos);
        });

        it('identifies semi-join WHERE subquery scope with its own FROM object', () => {
            const query = 'SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact WHERE )';
            const cursorPos = query.length - 1;
            const { scope, rootObject, maskedBefore } = getSoqlAutocompleteScope(maskQuotedStrings(query), cursorPos);

            expect(scope.isChildRelationship).toBe(false);
            expect(scope.sourceName).toBe('Contact');
            expect(rootObject).toBe('Account');
            expect(maskedBefore).toHaveLength(cursorPos);
        });
    });
});
