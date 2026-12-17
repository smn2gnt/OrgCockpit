import {
    SKIP_COLUMN_VALUE,
    UNMAPPED_COLUMN_VALUE,
    UPSERT_ID_FIELD,
    VALUE_MODE_DEFAULT_IF_BLANK,
    VALUE_MODE_FIXED,
    VALUE_MODE_NULL,
    VALUE_MODE_SOURCE,
    buildBulkCsvFromPreparedRows,
    buildCsvFromRows,
    buildImportPayloads,
    buildInitialColumnMappings,
    buildTsvFromRows,
    coerceImportValue,
    detectInputFormat,
    evaluateColumnMapping,
    generateTemplateTsv,
    getExternalIdFields,
    isValidSalesforceId,
    parseDelimitedText,
    parseImportData,
    parseJsonInput
} from '../dataImportParser';

const ACCOUNT_DESCRIBE = {
    name: 'Account',
    fields: [
        { name: 'Id', label: 'Account ID', type: 'id', createable: false, updateable: false, idLookup: true },
        {
            name: 'Name',
            label: 'Account Name',
            type: 'string',
            createable: true,
            updateable: true,
            nillable: false,
            defaultedOnCreate: false
        },
        {
            name: 'Description',
            label: 'Description',
            type: 'textarea',
            createable: true,
            updateable: true,
            nillable: true
        },
        {
            name: 'Industry',
            label: 'Industry',
            type: 'picklist',
            createable: true,
            updateable: true,
            nillable: true,
            restrictedPicklist: true,
            picklistValues: [
                { value: 'Technology', label: 'Technology', active: true },
                { value: 'Energy', label: 'Energy', active: true },
                { value: 'Legacy', label: 'Legacy', active: false }
            ]
        },
        {
            name: 'External_Code__c',
            label: 'External Code',
            type: 'string',
            createable: true,
            updateable: true,
            externalId: true,
            nillable: true
        },
        { name: 'NumberOfEmployees', label: 'Employees', type: 'int', createable: true, updateable: true },
        { name: 'AnnualRevenue', label: 'Annual Revenue', type: 'currency', createable: true, updateable: true },
        { name: 'IsActive__c', label: 'Active', type: 'boolean', createable: true, updateable: true },
        { name: 'FoundedDate__c', label: 'Founded Date', type: 'date', createable: true, updateable: true },
        { name: 'SyncedAt__c', label: 'Synced At', type: 'datetime', createable: true, updateable: true },
        {
            name: 'ParentId',
            label: 'Parent Account ID',
            type: 'reference',
            createable: true,
            updateable: true,
            relationshipName: 'Parent',
            referenceTo: ['Account']
        },
        {
            name: 'Formula_Summary__c',
            label: 'Formula Summary',
            type: 'string',
            createable: false,
            updateable: false,
            calculated: true
        }
    ]
};

describe('dataImportParser', () => {
    describe('isValidSalesforceId', () => {
        it('accepts 15 and 18 alphanumeric IDs and rejects invalid values', () => {
            expect(isValidSalesforceId('001000000000001')).toBe(true);
            expect(isValidSalesforceId('001000000000001AAA')).toBe(true);
            expect(isValidSalesforceId('0010000')).toBe(false);
            expect(isValidSalesforceId('001000000000001AA!')).toBe(false);
            expect(isValidSalesforceId(null)).toBe(false);
        });
    });

    describe('detectInputFormat & parseDelimitedText & parseJsonInput & parseImportData', () => {
        it('detects TSV, CSV, semicolon CSV, and JSON accurately', () => {
            expect(detectInputFormat('Name\tIndustry\nAcme\tEnergy')).toBe('tsv');
            expect(detectInputFormat('Name,Industry\nAcme,Energy')).toBe('csv');
            expect(detectInputFormat('Name;Industry\nAcme;Energy')).toBe('semicolon');
            expect(detectInputFormat('[{"Name":"Acme"}]')).toBe('json');
        });

        it('parses quoted fields with commas, newlines, escaped quotes, and UTF-8 BOM', () => {
            const csv = '\uFEFFName,Notes\r\n"Acme, ""Inc""","Line 1\nLine 2"\r\nBeta,Plain';
            const parsed = parseDelimitedText(csv, ',');
            expect(parsed.headers).toEqual(['Name', 'Notes']);
            expect(parsed.rows).toEqual([
                { Name: 'Acme, "Inc"', Notes: 'Line 1\nLine 2' },
                { Name: 'Beta', Notes: 'Plain' }
            ]);
            expect(parsed.warnings).toEqual([]);
        });

        it('parses JSON arrays and Salesforce records wrapper while extracting object type', () => {
            const payload = JSON.stringify({
                records: [
                    {
                        attributes: { type: 'Account' },
                        Name: 'Acme',
                        Parent: { External_Code__c: 'PARENT-1' }
                    }
                ]
            });
            const parsed = parseJsonInput(payload);
            expect(parsed.error).toBe('');
            expect(parsed.detectedObjectType).toBe('Account');
            expect(parsed.headers).toEqual(['Name', 'Parent.External_Code__c']);
            expect(parsed.rows).toEqual([{ Name: 'Acme', 'Parent.External_Code__c': 'PARENT-1' }]);
        });

        it('detects 3-character key prefix from Id column in parseImportData', () => {
            const res = parseImportData('Id,Name\n001000000000001AAA,Acme');
            expect(res.format).toBe('csv');
            expect(res.detectedKeyPrefix).toBe('001');
        });
    });

    describe('mapping & external ID helpers', () => {
        it('lists custom external IDs before Id fallback', () => {
            const extIds = getExternalIdFields(ACCOUNT_DESCRIBE);
            expect(extIds.map((e) => e.name)).toEqual(['External_Code__c', UPSERT_ID_FIELD]);
        });

        it('auto-maps headers by API name/label, skips read-only fields, and parses relationship columns', () => {
            const headers = [
                '_Status',
                'Id',
                'account name',
                'Formula_Summary__c',
                'Parent.External_Code__c',
                'UnknownCol'
            ];
            const rows = [
                {
                    _Status: 'Success',
                    Id: '001000000000001AAA',
                    'account name': 'Acme',
                    Formula_Summary__c: 'Calc',
                    'Parent.External_Code__c': 'P-1',
                    UnknownCol: 'x'
                }
            ];
            const mappings = buildInitialColumnMappings(headers, rows, ACCOUNT_DESCRIBE, 'insert', '');

            expect(mappings[0].targetField).toBe(SKIP_COLUMN_VALUE);
            expect(mappings[1].targetField).toBe(SKIP_COLUMN_VALUE);
            expect(mappings[1].status).toContain('Read-only on Insert');
            expect(mappings[2].targetField).toBe('Name');
            expect(mappings[3].targetField).toBe(SKIP_COLUMN_VALUE);
            expect(mappings[4].isRelationshipRef).toBe(true);
            expect(mappings[4].relationshipName).toBe('Parent');
            expect(mappings[4].externalIdField).toBe('External_Code__c');
            expect(mappings[4].lookupFieldName).toBe('ParentId');
            expect(mappings[5].targetField).toBe(UNMAPPED_COLUMN_VALUE);
        });

        it('evaluates delete and upsert mappings appropriately', () => {
            const delId = evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'delete', '');
            expect(delId.status).toBe('Delete Key');

            const upsExt = evaluateColumnMapping(
                'External_Code__c',
                'EXT-1',
                'External_Code__c',
                ACCOUNT_DESCRIBE,
                'upsert',
                'External_Code__c'
            );
            expect(upsExt.status).toBe('Match Key');
        });
    });

    describe('coerceImportValue', () => {
        it('coerces boolean, int, currency, date, datetime, and blank cells', () => {
            expect(coerceImportValue('yes', { type: 'boolean' })).toEqual({ include: true, value: true });
            expect(coerceImportValue('0', { type: 'boolean' })).toEqual({ include: true, value: false });
            expect(coerceImportValue('invalid', { type: 'boolean' }).error).toContain('Invalid boolean');

            expect(coerceImportValue('42', { type: 'int' })).toEqual({ include: true, value: 42 });
            expect(coerceImportValue('42.5', { type: 'int' }).error).toContain('Invalid integer');

            expect(coerceImportValue('1250.75', { type: 'currency' })).toEqual({ include: true, value: 1250.75 });

            expect(coerceImportValue('2026-05-15', { type: 'date' })).toEqual({ include: true, value: '2026-05-15' });
            expect(coerceImportValue('2026-02-31', { type: 'date' }).error).toContain('Invalid calendar date');

            expect(coerceImportValue('2026-05-15 08:30:00', { type: 'datetime' })).toEqual({
                include: true,
                value: '2026-05-15T08:30:00Z'
            });

            expect(coerceImportValue('', { type: 'string' }, { treatBlankAsNull: false })).toEqual({ include: false });
            expect(coerceImportValue('', { type: 'string' }, { treatBlankAsNull: true })).toEqual({
                include: true,
                value: null,
                isExplicitNull: true
            });
        });
    });

    describe('buildImportPayloads', () => {
        it('builds insert payloads including nested relationship External ID references', () => {
            const rows = [{ Name: 'Acme', Employees: '100', 'Parent.External_Code__c': 'EXT-P1' }];
            const mappings = buildInitialColumnMappings(
                ['Name', 'Employees', 'Parent.External_Code__c'],
                rows,
                ACCOUNT_DESCRIBE,
                'insert',
                ''
            );
            const result = buildImportPayloads({
                rows,
                mappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'insert'
            });

            expect(result.globalErrors).toEqual([]);
            expect(result.validCount).toBe(1);
            expect(result.preparedRows[0].payload).toEqual({
                attributes: { type: 'Account' },
                Name: 'Acme',
                NumberOfEmployees: 100,
                Parent: { External_Code__c: 'EXT-P1' }
            });
        });

        it('validates update IDs and blocks mixed Id-based upsert when All-or-None is enabled in REST mode', () => {
            const updateRows = [
                { Id: '001000000000001AAA', Name: 'Good' },
                { Id: 'bad-id', Name: 'Bad' }
            ];
            const updateMappings = buildInitialColumnMappings(
                ['Id', 'Name'],
                updateRows,
                ACCOUNT_DESCRIBE,
                'update',
                ''
            );
            const updatePrep = buildImportPayloads({
                rows: updateRows,
                mappings: updateMappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(updatePrep.validCount).toBe(1);
            expect(updatePrep.invalidCount).toBe(1);
            expect(updatePrep.preparedRows[1].validationError).toContain('Invalid Record Id');

            const upsertRows = [
                { Id: '001000000000001AAA', Name: 'Upd' },
                { Id: '', Name: 'Ins' }
            ];
            const upsertMappings = buildInitialColumnMappings(
                ['Id', 'Name'],
                upsertRows,
                ACCOUNT_DESCRIBE,
                'upsert',
                UPSERT_ID_FIELD
            );
            const upsertPrep = buildImportPayloads({
                rows: upsertRows,
                mappings: upsertMappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'upsert',
                externalIdField: UPSERT_ID_FIELD,
                apiMode: 'rest',
                allOrNone: true
            });
            expect(upsertPrep.globalErrors[0]).toContain('All-or-None');
        });

        it('builds delete payloads and Bulk API 2.0 CSV output', () => {
            const rows = [{ Id: '001000000000001AAA' }];
            const mappings = buildInitialColumnMappings(['Id'], rows, ACCOUNT_DESCRIBE, 'delete', '');
            const prep = buildImportPayloads({
                rows,
                mappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'delete'
            });
            expect(prep.preparedRows[0].payload).toEqual({ id: '001000000000001AAA' });
            expect(buildBulkCsvFromPreparedRows({ preparedRows: prep.preparedRows, mappings, action: 'delete' })).toBe(
                'Id\n001000000000001AAA'
            );
        });
    });

    describe('CSV, TSV, Bulk CSV, and template serialization', () => {
        it('formats CSV, TSV, Bulk CSV with #N/A nulls, and object templates', () => {
            expect(buildCsvFromRows(['Name', 'Notes'], [['Acme, Inc', 'Line1\nLine2']], '\n')).toBe(
                'Name,Notes\n"Acme, Inc","Line1\nLine2"'
            );
            expect(buildTsvFromRows(['A', 'B'], [['x\ty', 'z']])).toBe('A\tB\n"x\ty"\tz');

            const rows = [{ Name: 'Acme', Employees: '', 'Parent.External_Code__c': '' }];
            const mappings = buildInitialColumnMappings(
                ['Name', 'Employees', 'Parent.External_Code__c'],
                rows,
                ACCOUNT_DESCRIBE,
                'insert',
                ''
            );
            const prep = buildImportPayloads({
                rows,
                mappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'insert',
                treatBlankAsNull: true
            });
            const bulkCsv = buildBulkCsvFromPreparedRows({
                preparedRows: prep.preparedRows,
                mappings,
                action: 'insert'
            });
            expect(bulkCsv).toBe('Name,NumberOfEmployees,Parent.External_Code__c\nAcme,#N/A,#N/A');

            const tpl = generateTemplateTsv(ACCOUNT_DESCRIBE, 'insert', '');
            expect(tpl.startsWith('Name\t')).toBe(true);
            expect(generateTemplateTsv(ACCOUNT_DESCRIBE, 'delete', '')).toBe('Id\n');
        });
    });

    describe('value modes (fixed, null, default_if_blank) and virtual constant fields', () => {
        it('evaluates value modes, key field normalization, and virtual row statuses', () => {
            const fixed = evaluateColumnMapping('Industry', 'Energy', 'Industry', ACCOUNT_DESCRIBE, 'update', '', '', {
                valueMode: VALUE_MODE_FIXED,
                overrideValue: 'Technology'
            });
            expect(fixed.valueMode).toBe(VALUE_MODE_FIXED);
            expect(fixed.overrideValue).toBe('Technology');
            expect(fixed.status).toBe('Fixed Value');

            const setNull = evaluateColumnMapping(
                'Description',
                'x',
                'Description',
                ACCOUNT_DESCRIBE,
                'update',
                '',
                '',
                {
                    valueMode: VALUE_MODE_NULL,
                    overrideValue: 'ignored'
                }
            );
            expect(setNull.valueMode).toBe(VALUE_MODE_NULL);
            expect(setNull.overrideValue).toBe('');
            expect(setNull.status).toBe('Set Null');

            const defBlank = evaluateColumnMapping('Industry', '', 'Industry', ACCOUNT_DESCRIBE, 'update', '', '', {
                valueMode: VALUE_MODE_DEFAULT_IF_BLANK,
                overrideValue: 'Energy'
            });
            expect(defBlank.valueMode).toBe(VALUE_MODE_DEFAULT_IF_BLANK);
            expect(defBlank.status).toBe('Default/Blank');

            // Key fields always normalize back to source mode
            const updId = evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'update', '', '', {
                valueMode: VALUE_MODE_FIXED,
                overrideValue: '001000000000002AAA'
            });
            expect(updId.valueMode).toBe(VALUE_MODE_SOURCE);
            expect(updId.status).toBe('Record ID');

            const upsExt = evaluateColumnMapping(
                'External_Code__c',
                'EXT-1',
                'External_Code__c',
                ACCOUNT_DESCRIBE,
                'upsert',
                'External_Code__c',
                '',
                { valueMode: VALUE_MODE_NULL }
            );
            expect(upsExt.valueMode).toBe(VALUE_MODE_SOURCE);
            expect(upsExt.status).toBe('Match Key');

            // Virtual row states
            const vUnselected = evaluateColumnMapping(
                '__CONST_1__',
                '',
                UNMAPPED_COLUMN_VALUE,
                ACCOUNT_DESCRIBE,
                'update',
                '',
                '',
                { isVirtual: true, valueMode: VALUE_MODE_FIXED, overrideValue: 'abc' }
            );
            expect(vUnselected.isVirtual).toBe(true);
            expect(vUnselected.status).toBe('Select Field');

            const vKey = evaluateColumnMapping('__CONST_2__', '', 'Id', ACCOUNT_DESCRIBE, 'update', '', '', {
                isVirtual: true,
                valueMode: VALUE_MODE_FIXED,
                overrideValue: '001000000000001AAA'
            });
            expect(vKey.status).toBe('Key (Needs Data)');

            const vNull = evaluateColumnMapping('__CONST_3__', '', 'Description', ACCOUNT_DESCRIBE, 'update', '', '', {
                isVirtual: true,
                valueMode: VALUE_MODE_NULL
            });
            expect(vNull.valueMode).toBe(VALUE_MODE_NULL);
            expect(vNull.status).toBe('Set Null');

            const vFixedRel = evaluateColumnMapping(
                '__CONST_4__',
                '',
                'Parent.External_Code__c',
                ACCOUNT_DESCRIBE,
                'update',
                '',
                '',
                { isVirtual: true, valueMode: VALUE_MODE_FIXED, overrideValue: 'PARENT-9' }
            );
            expect(vFixedRel.isRelationshipRef).toBe(true);
            expect(vFixedRel.status).toBe('Rel (Fixed)');
        });

        it('applies Fixed Value, Set to Null, and Default if Blank across REST and Bulk CSV payloads', () => {
            const rows = [
                {
                    Name: 'Alpha',
                    Employees: '10',
                    Active: 'true',
                    Founded: '2020-01-01',
                    Description: 'Keep or clear',
                    Industry: 'Energy',
                    'Parent.External_Code__c': 'OLD-P'
                },
                {
                    Name: 'Beta',
                    Employees: '20',
                    Active: 'false',
                    Founded: '2021-01-01',
                    Description: 'Another',
                    Industry: '',
                    'Parent.External_Code__c': ''
                },
                {
                    Name: 'Gamma',
                    Employees: '30',
                    Active: 'true',
                    Founded: '2022-01-01',
                    Description: '',
                    Industry: '#N/A',
                    'Parent.External_Code__c': 'KEEP-P'
                }
            ];

            const mappings = [
                evaluateColumnMapping('Name', 'Alpha', 'Name', ACCOUNT_DESCRIBE, 'insert', ''),
                evaluateColumnMapping('Employees', '10', 'NumberOfEmployees', ACCOUNT_DESCRIBE, 'insert', '', '', {
                    valueMode: VALUE_MODE_FIXED,
                    overrideValue: '250'
                }),
                evaluateColumnMapping('Active', 'true', 'IsActive__c', ACCOUNT_DESCRIBE, 'insert', '', '', {
                    valueMode: VALUE_MODE_FIXED,
                    overrideValue: 'false'
                }),
                evaluateColumnMapping('Founded', '2020-01-01', 'FoundedDate__c', ACCOUNT_DESCRIBE, 'insert', '', '', {
                    valueMode: VALUE_MODE_FIXED,
                    overrideValue: '2026-06-01'
                }),
                evaluateColumnMapping(
                    'Description',
                    'Keep or clear',
                    'Description',
                    ACCOUNT_DESCRIBE,
                    'insert',
                    '',
                    '',
                    { valueMode: VALUE_MODE_NULL }
                ),
                evaluateColumnMapping('Industry', 'Energy', 'Industry', ACCOUNT_DESCRIBE, 'insert', '', '', {
                    valueMode: VALUE_MODE_DEFAULT_IF_BLANK,
                    overrideValue: 'Technology'
                }),
                evaluateColumnMapping(
                    'Parent.External_Code__c',
                    'OLD-P',
                    'Parent.External_Code__c',
                    ACCOUNT_DESCRIBE,
                    'insert',
                    '',
                    '',
                    { valueMode: VALUE_MODE_FIXED, overrideValue: 'NEW-PARENT' }
                )
            ];

            const prep = buildImportPayloads({
                rows,
                mappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'insert',
                treatBlankAsNull: true
            });

            expect(prep.globalErrors).toEqual([]);
            expect(prep.validCount).toBe(3);

            // Row 1: populated Industry kept; fixed overrides applied; Description set to null even with treatBlankAsNull
            expect(prep.preparedRows[0].payload).toEqual({
                attributes: { type: 'Account' },
                Name: 'Alpha',
                NumberOfEmployees: 250,
                IsActive__c: false,
                FoundedDate__c: '2026-06-01',
                Description: null,
                Industry: 'Energy',
                Parent: { External_Code__c: 'NEW-PARENT' }
            });
            expect(prep.preparedRows[0].coercedFlat.Description).toBe('#N/A');

            // Row 2: blank Industry gets default 'Technology' instead of null despite treatBlankAsNull: true
            expect(prep.preparedRows[1].payload.Industry).toBe('Technology');

            // Row 3: explicit #N/A in Industry stays null (not treated as blank)
            expect(prep.preparedRows[2].payload.Industry).toBeNull();
            expect(prep.preparedRows[2].coercedFlat.Industry).toBe('#N/A');

            // Relationship Set to Null clears lookup field
            const nullRelMappings = [
                evaluateColumnMapping('Name', 'Alpha', 'Name', ACCOUNT_DESCRIBE, 'insert', ''),
                evaluateColumnMapping(
                    'Parent.External_Code__c',
                    'OLD-P',
                    'Parent.External_Code__c',
                    ACCOUNT_DESCRIBE,
                    'insert',
                    '',
                    '',
                    { valueMode: VALUE_MODE_NULL }
                )
            ];
            const nullRelPrep = buildImportPayloads({
                rows: [rows[0]],
                mappings: nullRelMappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'insert'
            });
            expect(nullRelPrep.preparedRows[0].payload.ParentId).toBeNull();
            expect(nullRelPrep.preparedRows[0].coercedFlat['Parent.External_Code__c']).toBe('#N/A');
        });

        it('supports Id-only update with virtual constant and null fields in REST and Bulk CSV', () => {
            const rows = [{ Id: '001000000000001AAA' }, { Id: '001000000000002AAA' }];
            const mappings = [
                evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'update', ''),
                evaluateColumnMapping('__CONST_1__', '', 'Description', ACCOUNT_DESCRIBE, 'update', '', '', {
                    isVirtual: true,
                    valueMode: VALUE_MODE_NULL
                }),
                evaluateColumnMapping('__CONST_2__', '', 'Industry', ACCOUNT_DESCRIBE, 'update', '', '', {
                    isVirtual: true,
                    valueMode: VALUE_MODE_FIXED,
                    overrideValue: 'Technology'
                })
            ];

            const prep = buildImportPayloads({
                rows,
                mappings,
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(prep.globalErrors).toEqual([]);
            expect(prep.warnings).toEqual([]);
            expect(prep.validCount).toBe(2);
            expect(prep.preparedRows[0].payload).toEqual({
                attributes: { type: 'Account' },
                id: '001000000000001AAA',
                Description: null,
                Industry: 'Technology'
            });

            const bulkCsv = buildBulkCsvFromPreparedRows({
                preparedRows: prep.preparedRows,
                mappings,
                action: 'update'
            });
            expect(bulkCsv).toBe(
                'Id,Description,Industry\n001000000000001AAA,#N/A,Technology\n001000000000002AAA,#N/A,Technology'
            );
        });

        it('reports validation errors and warnings for invalid overrides, duplicates, key misuse, and nullability', () => {
            const rows = [{ Id: '001000000000001AAA', Name: 'Acme' }];

            // Empty fixed/default values + bad coerced type
            const invalidOverridePrep = buildImportPayloads({
                rows,
                mappings: [
                    evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'update', ''),
                    evaluateColumnMapping('Name', 'Acme', 'Name', ACCOUNT_DESCRIBE, 'update', '', '', {
                        valueMode: VALUE_MODE_FIXED,
                        overrideValue: ''
                    }),
                    evaluateColumnMapping('__CONST_1__', '', 'NumberOfEmployees', ACCOUNT_DESCRIBE, 'update', '', '', {
                        isVirtual: true,
                        valueMode: VALUE_MODE_FIXED,
                        overrideValue: 'not-an-int'
                    }),
                    evaluateColumnMapping('Description', '', 'Description', ACCOUNT_DESCRIBE, 'update', '', '', {
                        valueMode: VALUE_MODE_DEFAULT_IF_BLANK,
                        overrideValue: ''
                    })
                ],
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(invalidOverridePrep.globalErrors.some((e) => e.includes('enter a Fixed Value'))).toBe(true);
            expect(invalidOverridePrep.globalErrors.some((e) => e.includes('Invalid integer'))).toBe(true);
            expect(invalidOverridePrep.globalErrors.some((e) => e.includes('Default if Blank'))).toBe(true);

            // Duplicate target between source column and virtual constant row
            const dupPrep = buildImportPayloads({
                rows,
                mappings: [
                    evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'update', ''),
                    evaluateColumnMapping('Name', 'Acme', 'Name', ACCOUNT_DESCRIBE, 'update', ''),
                    evaluateColumnMapping('__CONST_1__', '', 'Name', ACCOUNT_DESCRIBE, 'update', '', '', {
                        isVirtual: true,
                        valueMode: VALUE_MODE_FIXED,
                        overrideValue: 'Override'
                    })
                ],
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(
                dupPrep.globalErrors.some((e) => e.includes('Duplicate field mapping') && e.includes('Constant field'))
            ).toBe(true);

            // Virtual row targeting Id on update and External_Code__c on upsert
            const virtualKeyUpdate = buildImportPayloads({
                rows: [{ Name: 'Acme' }],
                mappings: [
                    evaluateColumnMapping('Name', 'Acme', 'Name', ACCOUNT_DESCRIBE, 'update', ''),
                    evaluateColumnMapping('__CONST_1__', '', 'Id', ACCOUNT_DESCRIBE, 'update', '', '', {
                        isVirtual: true,
                        valueMode: VALUE_MODE_FIXED,
                        overrideValue: '001000000000001AAA'
                    })
                ],
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(virtualKeyUpdate.globalErrors.some((e) => e.includes('requires a column mapped to "Id"'))).toBe(
                true
            );
            expect(
                virtualKeyUpdate.globalErrors.some((e) => e.includes('Constant field cannot target key field "Id"'))
            ).toBe(true);

            const virtualKeyUpsert = buildImportPayloads({
                rows: [{ Name: 'Acme' }],
                mappings: [
                    evaluateColumnMapping('Name', 'Acme', 'Name', ACCOUNT_DESCRIBE, 'upsert', 'External_Code__c'),
                    evaluateColumnMapping(
                        '__CONST_1__',
                        '',
                        'External_Code__c',
                        ACCOUNT_DESCRIBE,
                        'upsert',
                        'External_Code__c',
                        '',
                        { isVirtual: true, valueMode: VALUE_MODE_FIXED, overrideValue: 'EXT-1' }
                    )
                ],
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'upsert',
                externalIdField: 'External_Code__c'
            });
            expect(
                virtualKeyUpsert.globalErrors.some((e) =>
                    e.includes('Constant field cannot target key field "External_Code__c"')
                )
            ).toBe(true);

            // Warnings: null on boolean, null on non-nillable Name, unknown restricted picklist value, unselected virtual row
            const warnPrep = buildImportPayloads({
                rows,
                mappings: [
                    evaluateColumnMapping('Id', '001000000000001AAA', 'Id', ACCOUNT_DESCRIBE, 'update', ''),
                    evaluateColumnMapping('Name', 'Acme', 'Name', ACCOUNT_DESCRIBE, 'update', '', '', {
                        valueMode: VALUE_MODE_NULL
                    }),
                    evaluateColumnMapping('__CONST_1__', '', 'IsActive__c', ACCOUNT_DESCRIBE, 'update', '', '', {
                        isVirtual: true,
                        valueMode: VALUE_MODE_NULL
                    }),
                    evaluateColumnMapping('__CONST_2__', '', 'Industry', ACCOUNT_DESCRIBE, 'update', '', '', {
                        isVirtual: true,
                        valueMode: VALUE_MODE_FIXED,
                        overrideValue: 'NotInPicklist'
                    }),
                    evaluateColumnMapping(
                        '__CONST_3__',
                        '',
                        UNMAPPED_COLUMN_VALUE,
                        ACCOUNT_DESCRIBE,
                        'update',
                        '',
                        '',
                        {
                            isVirtual: true,
                            valueMode: VALUE_MODE_FIXED,
                            overrideValue: ''
                        }
                    )
                ],
                objectName: 'Account',
                objectDescribe: ACCOUNT_DESCRIBE,
                action: 'update'
            });
            expect(warnPrep.globalErrors).toEqual([]);
            expect(warnPrep.warnings.some((w) => w.includes('boolean (checkbox)'))).toBe(true);
            expect(warnPrep.warnings.some((w) => w.includes('non-nillable'))).toBe(true);
            expect(warnPrep.warnings.some((w) => w.includes('active picklist values'))).toBe(true);
            expect(warnPrep.warnings.some((w) => w.includes('constant field row(s)'))).toBe(true);
        });
    });
});
