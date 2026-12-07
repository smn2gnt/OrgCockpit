@IsTest
private class OrgCockpitFormulaControllerTest {
    @IsTest
    static void testAutoDetectSingleRecordAndOverrides() {
        OrgCockpitFormulaController.bypassPermissionCheckForTest = true;

        Account acc = new Account(Name = 'Acme Corp', Industry = 'Technology', AnnualRevenue = 250000);
        insert acc;

        // 1. AUTO detect STRING
        String strReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'Name & " (" & TEXT(Industry) & ")"',
            'returnType' => 'AUTO',
            'mode' => 'record',
            'recordId' => acc.Id
        });
        Map<String, Object> strRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(strReq)
        );
        System.assertEquals(true, strRes.get('valid'));
        System.assertEquals('STRING', strRes.get('returnType'));
        System.assertEquals(true, strRes.get('autoDetected'));
        List<Object> strRows = (List<Object>) strRes.get('rows');
        System.assertEquals('Acme Corp (Technology)', ((Map<String, Object>) strRows[0]).get('formattedValue'));

        // 2. AUTO detect BOOLEAN + fieldOverrides in memory
        String boolReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'AnnualRevenue > 1000000',
            'returnType' => 'AUTO',
            'mode' => 'record',
            'recordId' => acc.Id,
            'fieldOverrides' => new Map<String, Object>{ 'AnnualRevenue' => 2500000 }
        });
        Map<String, Object> boolRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(boolReq)
        );
        System.assertEquals(true, boolRes.get('valid'));
        System.assertEquals('BOOLEAN', boolRes.get('returnType'));
        List<Object> boolRows = (List<Object>) boolRes.get('rows');
        System.assertEquals(true, ((Map<String, Object>) boolRows[0]).get('value'));

        // 3. Explicit DECIMAL + treatNumericNullAsZero
        String decReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'AnnualRevenue * 0.10',
            'returnType' => 'DECIMAL',
            'treatNumericNullAsZero' => true,
            'mode' => 'record',
            'recordId' => acc.Id
        });
        Map<String, Object> decRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(decReq)
        );
        System.assertEquals(true, decRes.get('valid'));
        System.assertEquals('DECIMAL', decRes.get('returnType'));
        List<Object> decRows = (List<Object>) decRes.get('rows');
        System.assertEquals(25000, Decimal.valueOf(String.valueOf(((Map<String, Object>) decRows[0]).get('value'))));
    }

    @IsTest
    static void testTemplateModeParentTraversalAndBatchModes() {
        OrgCockpitFormulaController.bypassPermissionCheckForTest = true;

        Account acc = new Account(Name = 'Parent Org');
        insert acc;
        Contact c1 = new Contact(FirstName = 'Ada', LastName = 'Lovelace', AccountId = acc.Id);
        Contact c2 = new Contact(FirstName = 'Alan', LastName = 'Turing', AccountId = acc.Id);
        insert new List<Contact>{ c1, c2 };

        // Parent traversal in recordIds batch mode
        String batchReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Contact',
            'formula' => 'Account.Name & " - " & LastName',
            'returnType' => 'STRING',
            'mode' => 'recordIds',
            'recordIds' => new List<String>{ c2.Id, c1.Id }
        });
        Map<String, Object> batchRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(batchReq)
        );
        System.assertEquals(true, batchRes.get('valid'));
        List<Object> refFields = (List<Object>) batchRes.get('referencedFields');
        System.assert(refFields.size() >= 2, 'Expected Account.Name and LastName referenced');

        List<Object> rows = (List<Object>) batchRes.get('rows');
        System.assertEquals(2, rows.size());
        System.assertEquals('Parent Org - Turing', ((Map<String, Object>) rows[0]).get('formattedValue'));
        System.assertEquals('Parent Org - Lovelace', ((Map<String, Object>) rows[1]).get('formattedValue'));

        // Template mode + SOQL WHERE mode
        String soqlReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Contact',
            'formula' => 'Hello {!FirstName} {!LastName}',
            'parseAsTemplate' => true,
            'mode' => 'soql',
            'whereClause' => 'LastName = \'Lovelace\'',
            'limitCount' => 10
        });
        Map<String, Object> soqlRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(soqlReq)
        );
        System.assertEquals(true, soqlRes.get('valid'));
        System.assertEquals('STRING', soqlRes.get('returnType'));
        List<Object> soqlRows = (List<Object>) soqlRes.get('rows');
        System.assertEquals(1, soqlRows.size());
        System.assertEquals('Hello Ada Lovelace', ((Map<String, Object>) soqlRows[0]).get('formattedValue'));

        // ValidateOnly mode
        String valReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'TODAY()',
            'returnType' => 'AUTO',
            'mode' => 'validateOnly'
        });
        Map<String, Object> valRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(valReq)
        );
        System.assertEquals(true, valRes.get('valid'));
        System.assertEquals('DATE', valRes.get('returnType'));
    }

    @IsTest
    static void testCompileErrorAndValidationGuards() {
        OrgCockpitFormulaController.bypassPermissionCheckForTest = true;

        String badSyntaxReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'NonExistent_Field__c + 1',
            'returnType' => 'AUTO',
            'mode' => 'validateOnly'
        });
        Map<String, Object> badRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(badSyntaxReq)
        );
        System.assertEquals(false, badRes.get('valid'));
        System.assertNotEquals('', String.valueOf(badRes.get('compileError')));

        Boolean threwBlank = false;
        try {
            OrgCockpitFormulaController.evaluateFormula('');
        } catch (AuraHandledException ex) {
            threwBlank = true;
        }
        System.assert(threwBlank);

        Boolean threwSemicolon = false;
        try {
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'soql',
                'whereClause' => 'Name != null; DELETE FROM Account'
            }));
        } catch (AuraHandledException ex) {
            threwSemicolon = true;
        }
        System.assert(threwSemicolon);

        // Template mode referencing a bare picklist returns sanitized error without raw HTML links
        String tplPicklistReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => '{!Industry}',
            'parseAsTemplate' => true,
            'mode' => 'validateOnly'
        });
        Map<String, Object> tplPicklistRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(tplPicklistReq)
        );
        System.assertEquals(false, tplPicklistRes.get('valid'));
        String errText = String.valueOf(tplPicklistRes.get('compileError'));
        System.assert(!errText.containsIgnoreCase('<a'), 'compileError should not contain raw anchor tags: ' + errText);
        System.assert(!errText.containsIgnoreCase('href='), 'compileError should not contain href attributes: ' + errText);

        // Sanitizer helper unit check
        String sanitized = OrgCockpitFormulaController.sanitizeFormulaError(
            'Picklist error &amp; details <a href="https://help.salesforce.com">Tell me more!</a>'
        );
        System.assertEquals('Picklist error & details', sanitized);
    }

    private static void assertThrowsAura(String reqJson, String msg) {
        Boolean threw = false;
        try {
            OrgCockpitFormulaController.evaluateFormula(reqJson);
        } catch (AuraHandledException ex) {
            threw = true;
        }
        System.assert(threw, msg);
    }

    @IsTest
    static void testPermissionAndInputValidationGuards() {
        Profile stdProfile = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];
        User stdUser = new User(
            Alias = 'fstd',
            Email = 'fstd@orgcockpit.example.com',
            EmailEncodingKey = 'UTF-8',
            LastName = 'FormulaStd',
            LanguageLocaleKey = 'en_US',
            LocaleSidKey = 'en_US',
            ProfileId = stdProfile.Id,
            TimeZoneSidKey = 'America/Los_Angeles',
            UserName = 'fstd' + DateTime.now().getTime() + '@orgcockpit.example.com'
        );

        String validReq = JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'Name',
            'mode' => 'validateOnly'
        });

        // Permission check without bypass
        OrgCockpitFormulaController.bypassPermissionCheckForTest = false;
        System.runAs(stdUser) {
            assertThrowsAura(validReq, 'Expected AuraHandledException when OrgCockpit_Access is missing');
        }

        // Inaccessible SObject check
        OrgCockpitFormulaController.bypassPermissionCheckForTest = true;
        System.runAs(stdUser) {
            String inaccessibleObj = null;
            for (Schema.SObjectType sot : Schema.getGlobalDescribe().values()) {
                Schema.DescribeSObjectResult d = sot.getDescribe();
                if (!d.isAccessible()) {
                    inaccessibleObj = d.getName();
                    break;
                }
            }
            if (inaccessibleObj != null) {
                assertThrowsAura(
                    JSON.serialize(new Map<String, Object>{
                        'objectApiName' => inaccessibleObj,
                        'formula' => 'Id',
                        'mode' => 'validateOnly'
                    }),
                    'Expected AuraHandledException on inaccessible SObject'
                );
            }
        }

        // Malformed JSON, missing/unknown object, blank formula, unsupported returnType
        assertThrowsAura('{not-valid-json', 'Expected AuraHandledException for malformed JSON');
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{ 'objectApiName' => '', 'formula' => 'Name' }),
            'Expected AuraHandledException for blank objectApiName'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{ 'objectApiName' => 'NonExistentSObject__xyz', 'formula' => 'Name' }),
            'Expected AuraHandledException for unknown SObject'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{ 'objectApiName' => 'Account', 'formula' => '   ' }),
            'Expected AuraHandledException for blank formula'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'returnType' => 'UNSUPPORTED_TYPE',
                'mode' => 'validateOnly'
            }),
            'Expected AuraHandledException for unsupported returnType'
        );

        // Formula exceeding MAX_FORMULA_CHARS
        String tooLongResStr = OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'A'.repeat(3901),
            'mode' => 'validateOnly'
        }));
        Map<String, Object> tooLongRes = (Map<String, Object>) JSON.deserializeUntyped(tooLongResStr);
        System.assertEquals(false, tooLongRes.get('valid'));
        System.assertEquals(0, Integer.valueOf(tooLongRes.get('durationMs')));

        // Explicit returnType compile failure
        String explicitErrStr = OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
            'objectApiName' => 'Account',
            'formula' => 'Name',
            'returnType' => 'BOOLEAN',
            'mode' => 'validateOnly'
        }));
        Map<String, Object> explicitErrRes = (Map<String, Object>) JSON.deserializeUntyped(explicitErrStr);
        System.assertEquals(false, explicitErrRes.get('valid'));
        System.assertNotEquals('', String.valueOf(explicitErrRes.get('compileError')));
    }

    @IsTest
    static void testModesAndEvaluationEdgeCases() {
        OrgCockpitFormulaController.bypassPermissionCheckForTest = true;

        Account acc = new Account(Name = 'Edge Case Account', NumberOfEmployees = 0, Description = 'abc');
        insert acc;
        Account deletedAcc = new Account(Name = 'To Be Deleted');
        insert deletedAcc;
        Id deletedAccId = deletedAcc.Id;
        delete deletedAcc;

        // record mode validation guards
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'record',
                'recordId' => ''
            }),
            'Expected AuraHandledException for blank recordId'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'record',
                'recordId' => 'not-an-id'
            }),
            'Expected AuraHandledException for invalid recordId'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'record',
                'recordId' => deletedAccId
            }),
            'Expected AuraHandledException for deleted/missing recordId'
        );

        // recordIds mode guards and 200-record cap
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'recordIds',
                'recordIds' => new List<Object>{ null, 'bad-id' }
            }),
            'Expected AuraHandledException when no valid recordIds provided'
        );

        List<Object> cappedIds = new List<Object>{ null, 'bad-id', acc.Id };
        for (Integer i = 0; i < 202; i++) {
            cappedIds.add('001000000000' + String.valueOf(i).leftPad(3, '0'));
        }
        Map<String, Object> cappedRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'recordIds',
                'recordIds' => cappedIds
            }))
        );
        System.assertEquals(true, cappedRes.get('valid'));
        System.assertEquals(1, ((List<Object>) cappedRes.get('rows')).size());

        // soql mode edge cases: invalid limitCount, WHERE/ORDER BY prefixes, and invalid SOQL
        Map<String, Object> soqlPrefixRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'soql',
                'whereClause' => 'WHERE Id = \'' + acc.Id + '\'',
                'orderByClause' => 'ORDER BY Name ASC',
                'limitCount' => 'invalid'
            }))
        );
        System.assertEquals(true, soqlPrefixRes.get('valid'));
        System.assertEquals(1, ((List<Object>) soqlPrefixRes.get('rows')).size());

        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Name',
                'mode' => 'soql',
                'whereClause' => 'NoSuchField__xyz = 1'
            }),
            'Expected AuraHandledException for invalid SOQL whereClause'
        );

        // Global variable + polymorphic Owner.Name path
        Map<String, Object> globalRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => '$User.Username & ":" & Owner.Name',
                'returnType' => 'STRING',
                'mode' => 'record',
                'recordId' => acc.Id
            }))
        );
        System.assert(globalRes.containsKey('valid'));

        // Explicit DATETIME + toJsonSafeValue(FormulaDateTime) + formatValue(Datetime)
        Map<String, Object> dtRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'NOW()',
                'returnType' => 'DATETIME',
                'mode' => 'record',
                'recordId' => acc.Id
            }))
        );
        System.assertEquals(true, dtRes.get('valid'));
        System.assertEquals('DATETIME', dtRes.get('returnType'));

        // Null evaluation result via fieldOverrides clearing Description
        Map<String, Object> nullRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => 'Description',
                'returnType' => 'STRING',
                'mode' => 'record',
                'recordId' => acc.Id,
                'fieldOverrides' => new Map<String, Object>{ 'Description' => '' }
            }))
        );
        Map<String, Object> nullSummary = (Map<String, Object>) nullRes.get('summary');
        System.assertEquals(1, Integer.valueOf(nullSummary.get('nullCount')));

        // Runtime evaluation error (division by zero)
        Map<String, Object> runtimeErrRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitFormulaController.evaluateFormula(JSON.serialize(new Map<String, Object>{
                'objectApiName' => 'Account',
                'formula' => '1 / NumberOfEmployees',
                'returnType' => 'DECIMAL',
                'mode' => 'record',
                'recordId' => acc.Id
            }))
        );
        Map<String, Object> errSummary = (Map<String, Object>) runtimeErrRes.get('summary');
        System.assertEquals(1, Integer.valueOf(errSummary.get('errorCount')));
    }

    @IsTest
    static void testFormulaHelpersDirectly() {
        System.assertEquals('', OrgCockpitFormulaController.sanitizeFormulaError(null));
        System.assertEquals('', OrgCockpitFormulaController.sanitizeFormulaError(''));

        System.assertEquals(false, OrgCockpitFormulaController.isReturnTypeMismatchError(''));
        System.assertEquals(true, OrgCockpitFormulaController.isReturnTypeMismatchError('Expected Boolean, received Text'));
        System.assertEquals(false, OrgCockpitFormulaController.isReturnTypeMismatchError('Field does not exist'));

        System.assertEquals(
            'Subject',
            OrgCockpitFormulaController.findDisplayField(new Map<String, Schema.SObjectField>{ 'Subject' => Case.Subject })
        );
        System.assertEquals('Id', OrgCockpitFormulaController.findDisplayField(new Map<String, Schema.SObjectField>()));

        List<String> cols = new List<String>();
        Set<String> seen = new Set<String>();
        OrgCockpitFormulaController.addSelectColumn(cols, seen, '');
        OrgCockpitFormulaController.addSelectColumn(cols, seen, 'Name');
        OrgCockpitFormulaController.addSelectColumn(cols, seen, 'name');
        System.assertEquals(1, cols.size());

        List<String> expanded = OrgCockpitFormulaController.expandSelectFieldsForFormulas(
            Contact.SObjectType,
            Contact.SObjectType.getDescribe().fields.getMap(),
            'Name',
            new List<String>{ '', 'LastName', 'lastname', 'InvalidRel.Name', 'Owner.Name', 'Account.NoSuchField', 'Account.Name' }
        );
        System.assert(expanded.contains('Account.Name'));

        List<String> scalarCols = new List<String>();
        Set<String> scalarSeen = new Set<String>();
        OrgCockpitFormulaController.appendAccessibleScalarFields(
            Account.SObjectType.getDescribe().fields.getMap(),
            scalarCols,
            scalarSeen,
            10
        );
        System.assertEquals(10, scalarCols.size());

        System.assertEquals(
            FormulaEval.FormulaReturnType.BOOLEAN,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.BOOLEAN)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.DATE,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.DATE)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.DATETIME,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.DATETIME)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.TIME,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.TIME)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.DECIMAL,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.CURRENCY)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.ID,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.ID)
        );
        System.assertEquals(
            FormulaEval.FormulaReturnType.STRING,
            OrgCockpitFormulaController.mapDisplayTypeToFormulaReturnType(Schema.DisplayType.STRING)
        );

        Account acc = new Account(Name = 'Override Parent');
        insert acc;
        Map<String, Schema.SObjectField> accFields = Account.SObjectType.getDescribe().fields.getMap();
        OrgCockpitFormulaController.applyFieldOverrides(
            acc,
            new Map<String, Object>{
                'NoSuchField__c' => 'x',
                'Id' => acc.Id,
                'Name' => 'Updated Override',
                'Description' => null,
                'NumberOfEmployees' => '50',
                'AnnualRevenue' => '1234.56'
            },
            accFields
        );
        System.assertEquals('Updated Override', acc.Name);
        System.assertEquals(null, acc.Description);
        System.assertEquals(50, acc.NumberOfEmployees);
        System.assertEquals(1234.56, acc.AnnualRevenue);

        // Invalid coercion is safely ignored
        OrgCockpitFormulaController.applyFieldOverrides(
            acc,
            new Map<String, Object>{ 'NumberOfEmployees' => 'not-an-int' },
            accFields
        );
        System.assertEquals(50, acc.NumberOfEmployees);

        Product2 prod = new Product2(Name = 'Bool Override Prod');
        OrgCockpitFormulaController.applyFieldOverrides(
            prod,
            new Map<String, Object>{ 'IsActive' => 'true' },
            Product2.SObjectType.getDescribe().fields.getMap()
        );
        System.assertEquals(true, prod.IsActive);

        Contact con = new Contact(FirstName = 'Override', LastName = 'OverrideContact', Account = acc);
        OrgCockpitFormulaController.applyFieldOverrides(
            con,
            new Map<String, Object>{
                'Birthdate' => '2000-01-15',
                'AccountId' => acc.Id
            },
            Contact.SObjectType.getDescribe().fields.getMap()
        );
        System.assertEquals(Date.newInstance(2000, 1, 15), con.Birthdate);
        System.assertEquals(acc.Id, con.AccountId);

        Task tsk = new Task(Subject = 'Reminder Test');
        OrgCockpitFormulaController.applyFieldOverrides(
            tsk,
            new Map<String, Object>{ 'ReminderDateTime' => '2026-01-15T10:30:00.000Z' },
            Task.SObjectType.getDescribe().fields.getMap()
        );
        System.assertNotEquals(null, tsk.ReminderDateTime);

        Opportunity opp = new Opportunity(Name = 'Calc Skip Test');
        OrgCockpitFormulaController.applyFieldOverrides(
            opp,
            new Map<String, Object>{ 'ExpectedRevenue' => '9999' },
            Opportunity.SObjectType.getDescribe().fields.getMap()
        );
        System.assertEquals(null, opp.ExpectedRevenue);

        System.assertEquals(null, OrgCockpitFormulaController.extractFieldPathValue(null, 'Name'));
        System.assertEquals(null, OrgCockpitFormulaController.extractFieldPathValue(con, ''));
        System.assertEquals('OverrideContact', OrgCockpitFormulaController.extractFieldPathValue(con, 'LastName'));
        System.assertEquals('Updated Override', OrgCockpitFormulaController.extractFieldPathValue(con, 'Account.Name'));
        System.assertEquals(null, OrgCockpitFormulaController.extractFieldPathValue(con, 'Account.Parent.Name'));

        System.assertEquals('', OrgCockpitFormulaController.formatValue(null));
        System.assert(OrgCockpitFormulaController.formatValue(Datetime.now()).endsWith('Z'));
        System.assertEquals('abc', OrgCockpitFormulaController.formatValue('abc'));
    }
}
