import {
    applyEditorKeyEdit,
    computeCursorLineCol,
    computeInlineGhostCoords,
    computeInlineGhostPreview,
    formatSoqlOrSoslQuery,
    formatValuesAsSoqlInList,
    validateQueryDelimiters
} from '../soqlEditorHelper';

describe('soqlEditorHelper', () => {
    it('auto-closes (, single-quote, and { with cursor placed between them', () => {
        expect(applyEditorKeyEdit('WHERE Id IN ', 12, 12, '(')).toEqual({
            value: 'WHERE Id IN ()',
            selectionStart: 13,
            selectionEnd: 13
        });

        expect(applyEditorKeyEdit('WHERE Name = ', 13, 13, "'")).toEqual({
            value: "WHERE Name = ''",
            selectionStart: 14,
            selectionEnd: 14
        });

        expect(applyEditorKeyEdit('FIND ', 5, 5, '{')).toEqual({
            value: 'FIND {}',
            selectionStart: 6,
            selectionEnd: 6
        });
    });

    it('wraps selected text when typing (, single-quote, or {', () => {
        expect(applyEditorKeyEdit('WHERE Name = Acme', 13, 17, "'")).toEqual({
            value: "WHERE Name = 'Acme'",
            selectionStart: 14,
            selectionEnd: 18
        });

        expect(applyEditorKeyEdit('SELECT Id FROM Account WHERE a = 1', 29, 34, '(')).toEqual({
            value: 'SELECT Id FROM Account WHERE (a = 1)',
            selectionStart: 30,
            selectionEnd: 35
        });

        expect(applyEditorKeyEdit('FIND Acme', 5, 9, '{')).toEqual({
            value: 'FIND {Acme}',
            selectionStart: 6,
            selectionEnd: 10
        });
    });

    it('skips over matching closing delimiters and ignores escaped quotes', () => {
        expect(applyEditorKeyEdit("WHERE Name = ''", 14, 14, "'")).toEqual({
            value: "WHERE Name = ''",
            selectionStart: 15,
            selectionEnd: 15
        });

        expect(applyEditorKeyEdit('WHERE Id IN ()', 13, 13, ')')).toEqual({
            value: 'WHERE Id IN ()',
            selectionStart: 14,
            selectionEnd: 14
        });

        expect(applyEditorKeyEdit('FIND {}', 6, 6, '}')).toEqual({
            value: 'FIND {}',
            selectionStart: 7,
            selectionEnd: 7
        });

        // Escaped apostrophe should insert normally instead of auto-closing
        expect(applyEditorKeyEdit("WHERE Name = 'O\\", 16, 16, "'")).toBeNull();
    });

    it('deletes empty (), single-quote, and {} pairs on Backspace and preserves indentation on Enter', () => {
        expect(applyEditorKeyEdit('WHERE Id IN ()', 13, 13, 'Backspace')).toEqual({
            value: 'WHERE Id IN ',
            selectionStart: 12,
            selectionEnd: 12
        });

        expect(applyEditorKeyEdit("WHERE Name = ''", 14, 14, 'Backspace')).toEqual({
            value: 'WHERE Name = ',
            selectionStart: 13,
            selectionEnd: 13
        });

        expect(applyEditorKeyEdit('FIND {}', 6, 6, 'Backspace')).toEqual({
            value: 'FIND ',
            selectionStart: 5,
            selectionEnd: 5
        });

        expect(applyEditorKeyEdit('WHERE\n    Name = 1', 18, 18, 'Enter')).toEqual({
            value: 'WHERE\n    Name = 1\n    ',
            selectionStart: 23,
            selectionEnd: 23
        });
    });

    it('validateQueryDelimiters detects unclosed quotes, parens, braces, and ignores parens inside quotes', () => {
        expect(validateQueryDelimiters("SELECT Id FROM Account WHERE Name = '(Test)'")).toEqual({
            valid: true,
            warning: ''
        });
        expect(validateQueryDelimiters("SELECT Id FROM Account WHERE Name = 'Acme")).toEqual({
            valid: false,
            warning: "Unclosed single quote '"
        });
        expect(validateQueryDelimiters('SELECT Id, (SELECT Id FROM Contacts FROM Account')).toEqual({
            valid: false,
            warning: "Unclosed '('"
        });
        expect(validateQueryDelimiters('SELECT Id FROM Account WHERE Name = )')).toEqual({
            valid: false,
            warning: "Unexpected ')'"
        });
        expect(validateQueryDelimiters('FIND {Acme IN ALL FIELDS')).toEqual({
            valid: false,
            warning: "Unclosed '{'"
        });
    });

    it('computeCursorLineCol, formatValuesAsSoqlInList, and formatSoqlOrSoslQuery handle edge cases', () => {
        expect(computeCursorLineCol('SELECT Id\nFROM Account', 15)).toEqual({ line: 2, col: 6 });

        expect(formatValuesAsSoqlInList("001A\n'001B'\nO'Reilly, 001A")).toBe("('001A', '001B', 'O\\'Reilly')");
        expect(formatValuesAsSoqlInList('   ')).toBe('');

        expect(
            formatSoqlOrSoslQuery("SELECT Id, Name FROM Account WHERE Name = 'FROM WHERE' ORDER BY Name LIMIT 10")
        ).toBe("SELECT Id, Name\nFROM Account\nWHERE Name = 'FROM WHERE'\nORDER BY Name\nLIMIT 10");

        expect(formatSoqlOrSoslQuery('FIND {Acme Corp} IN ALL FIELDS RETURNING Account(Id, Name) LIMIT 20')).toBe(
            'FIND {Acme Corp}\nIN ALL FIELDS\nRETURNING Account(Id, Name)\nLIMIT 20'
        );
    });

    it('recursively formats nested SELECT subqueries, semi-joins, multi-line fields, and is idempotent', () => {
        const raw =
            'SELECT Id, Name, CreatedDate, LastModifiedDate, (SELECT Id FROM AccountContactRoles LIMIT 10), (SELECT Id, Name FROM Contacts) FROM Account WHERE Id IN (SELECT AccountId FROM Contact ) ORDER BY LastModifiedDate DESC LIMIT 50';

        const expected = [
            'SELECT',
            '    Id,',
            '    Name,',
            '    CreatedDate,',
            '    LastModifiedDate,',
            '    (',
            '        SELECT Id',
            '        FROM AccountContactRoles',
            '        LIMIT 10',
            '    ),',
            '    (',
            '        SELECT Id, Name',
            '        FROM Contacts',
            '    )',
            'FROM Account',
            'WHERE Id IN (',
            '    SELECT AccountId',
            '    FROM Contact',
            ')',
            'ORDER BY LastModifiedDate DESC',
            'LIMIT 50'
        ].join('\n');

        const formatted = formatSoqlOrSoslQuery(raw);
        expect(formatted).toBe(expected);
        expect(formatSoqlOrSoslQuery(formatted)).toBe(expected);
    });

    it('formats WHERE AND/OR conditions, preserves BETWEEN...AND, supports WITH SECURITY_ENFORCED, multi-object SOSL, and unbalanced parens safely', () => {
        const whereQuery =
            "select Id, Name from Opportunity where (StageName = 'Closed Won' OR StageName = 'Negotiation') and CreatedDate between 2026-01-01 and 2026-12-31 and Amount > 1000 with security_enforced order by CloseDate desc nulls last";
        expect(formatSoqlOrSoslQuery(whereQuery)).toBe(
            [
                'SELECT Id, Name',
                'FROM Opportunity',
                "WHERE (StageName = 'Closed Won' OR StageName = 'Negotiation')",
                '    AND CreatedDate between 2026-01-01 and 2026-12-31',
                '    AND Amount > 1000',
                'WITH SECURITY_ENFORCED',
                'ORDER BY CloseDate DESC NULLS LAST'
            ].join('\n')
        );

        const multiSosl =
            'find {Acme} in all fields returning Account(Id, Name), Contact(Id, Email WHERE Email != null) limit 25';
        expect(formatSoqlOrSoslQuery(multiSosl)).toBe(
            [
                'FIND {Acme}',
                'IN ALL FIELDS',
                'RETURNING',
                '    Account(Id, Name),',
                '    Contact(Id, Email WHERE Email != null)',
                'LIMIT 25'
            ].join('\n')
        );

        // Unbalanced parentheses never throw or loop infinitely
        expect(() => formatSoqlOrSoslQuery('SELECT Id, (SELECT Id FROM Contacts FROM Account')).not.toThrow();
    });

    it('computeInlineGhostPreview handles prefix suffix, label replacement, mid-line floating, and suppression cases', () => {
        const fieldSug = {
            insertValue: 'CreatedDate',
            label: 'Created Date',
            secondaryLabel: 'Created Date',
            replaceStart: 7
        };
        expect(computeInlineGhostPreview('SELECT Cre', 10, 10, fieldSug, { index: 0, total: 3 })).toEqual({
            mode: 'inline',
            text: 'atedDate',
            label: 'Created Date',
            countText: '1/3'
        });

        // Non-prefix label match at end of line shows arrow replacement
        const labelSug = {
            insertValue: 'CloseDate',
            label: 'Close Date',
            secondaryLabel: 'Close Date',
            replaceStart: 11
        };
        expect(computeInlineGhostPreview('SELECT Id, Close Da', 19, 19, labelSug, { index: 0, total: 1 })).toEqual({
            mode: 'inline-replace',
            text: ' \u2192 CloseDate',
            label: 'Close Date',
            countText: ''
        });

        // Mid-line trailing text uses floating mode so it never overlaps query text
        expect(computeInlineGhostPreview('SELECT Cre FROM Account', 10, 10, fieldSug, { index: 1, total: 4 })).toEqual({
            mode: 'floating',
            text: 'CreatedDate',
            label: 'Created Date',
            countText: '2/4'
        });

        // Exact match or active selection returns null
        expect(computeInlineGhostPreview('SELECT CreatedDate', 18, 18, fieldSug, { index: 0, total: 1 })).toBeNull();
        expect(computeInlineGhostPreview('SELECT Cre', 7, 10, fieldSug, { index: 0, total: 1 })).toBeNull();

        // Empty or whitespace-only editor returns null so placeholder is never overlapped
        expect(computeInlineGhostPreview('', 0, 0, fieldSug, { index: 0, total: 1 })).toBeNull();
        expect(computeInlineGhostPreview('   ', 3, 3, fieldSug, { index: 0, total: 1 })).toBeNull();

        // Stale pending keeps matching prefix shrinkage and suppresses non-prefix stale flash
        expect(
            computeInlineGhostPreview('SELECT Cre', 10, 10, fieldSug, {
                index: 0,
                total: 2,
                isStalePending: true
            })
        ).toEqual({
            mode: 'inline',
            text: 'atedDate',
            label: 'Created Date',
            countText: '1/2'
        });
        expect(
            computeInlineGhostPreview('SELECT Id, Close Da', 19, 19, labelSug, {
                index: 0,
                total: 1,
                isStalePending: true
            })
        ).toBeNull();
    });

    it('computeInlineGhostCoords positions inline and floating ghost overlays with scroll and clamping', () => {
        expect(
            computeInlineGhostCoords({
                mode: 'inline',
                caretLeft: 120,
                caretTop: 30,
                lineHeight: 20,
                editorWidth: 500,
                editorHeight: 140,
                scrollLeft: 20,
                scrollTop: 10
            })
        ).toEqual({
            visible: true,
            left: 100,
            top: 20,
            maxWidth: 388
        });

        expect(
            computeInlineGhostCoords({
                mode: 'floating',
                caretLeft: 420,
                caretTop: 40,
                lineHeight: 20,
                editorWidth: 500,
                editorHeight: 140
            })
        ).toEqual({
            visible: true,
            left: 152,
            top: 62,
            maxWidth: 340
        });

        // Out-of-viewport caret hides ghost
        expect(
            computeInlineGhostCoords({
                mode: 'inline',
                caretLeft: 50,
                caretTop: 10,
                editorWidth: 400,
                editorHeight: 120,
                scrollTop: 30
            })
        ).toEqual({
            visible: false,
            left: 0,
            top: 0,
            maxWidth: 0
        });

        // Floating chip flips above caret line when near bottom edge of textarea
        expect(
            computeInlineGhostCoords({
                mode: 'floating',
                caretLeft: 60,
                caretTop: 100,
                lineHeight: 20,
                editorWidth: 400,
                editorHeight: 120,
                chipHeight: 26
            })
        ).toEqual({
            visible: true,
            left: 52,
            top: 72,
            maxWidth: 340
        });
    });
});
