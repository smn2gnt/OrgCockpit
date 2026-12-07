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
}
