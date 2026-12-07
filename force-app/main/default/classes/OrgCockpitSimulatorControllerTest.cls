@IsTest
private class OrgCockpitSimulatorControllerTest {
    @IsTest
    static void testInsertDryRunRollsBackCompletely() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        String reqJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'insert',
            'objectApiName' => 'Account',
            'allOrNone' => false,
            'txId' => 'SIM_TEST_INSERT',
            'records' => new List<Object>{
                new Map<String, Object>{
                    'Name' => 'Sim Insert Rollback Test',
                    'Industry' => 'Technology',
                    'AnnualRevenue' => 500000
                }
            }
        });

        Test.startTest();
        String resStr = OrgCockpitSimulatorController.simulateDml(reqJson);
        Test.stopTest();

        Map<String, Object> res = (Map<String, Object>) JSON.deserializeUntyped(resStr);
        System.assertEquals(true, res.get('rolledBack'));
        System.assertEquals('insert', res.get('operation'));
        System.assertEquals('Account', res.get('objectApiName'));
        System.assertEquals('SIM_TEST_INSERT', res.get('txId'));

        Map<String, Object> summary = (Map<String, Object>) res.get('summary');
        System.assertEquals(1, Integer.valueOf(summary.get('total')));
        System.assertEquals(1, Integer.valueOf(summary.get('succeeded')));
        System.assertEquals(0, Integer.valueOf(summary.get('failed')));

        List<Object> rows = (List<Object>) res.get('rows');
        System.assertEquals(1, rows.size());
        Map<String, Object> row0 = (Map<String, Object>) rows[0];
        System.assertEquals(true, row0.get('success'));
        System.assertEquals('Created', row0.get('action'));
        System.assertNotEquals('', String.valueOf(row0.get('recordId')));

        List<Object> diffs = (List<Object>) row0.get('diffs');
        System.assert(diffs.size() > 0, 'Expected diffs for inserted record');

        Map<String, Object> limits = (Map<String, Object>) res.get('limits');
        Map<String, Object> dmlLimit = (Map<String, Object>) limits.get('dmlStatements');
        System.assert(Integer.valueOf(dmlLimit.get('used')) >= 1);

        // Verify zero database mutation
        System.assertEquals(0, [SELECT COUNT() FROM Account WHERE Name = 'Sim Insert Rollback Test']);
    }

    @IsTest
    static void testUpdateAndDeleteDryRunRollback() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        Account acc = new Account(Name = 'Original Account Name', Industry = 'Finance');
        insert acc;

        String updateJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'update',
            'objectApiName' => 'Account',
            'allOrNone' => false,
            'records' => new List<Object>{
                new Map<String, Object>{
                    'Id' => acc.Id,
                    'Name' => 'Modified Account Name',
                    'Industry' => 'Retail'
                }
            }
        });

        Test.startTest();
        String updResStr = OrgCockpitSimulatorController.simulateDml(updateJson);
        Map<String, Object> updRes = (Map<String, Object>) JSON.deserializeUntyped(updResStr);
        Map<String, Object> updSummary = (Map<String, Object>) updRes.get('summary');
        System.assertEquals(1, Integer.valueOf(updSummary.get('succeeded')));

        List<Object> updRows = (List<Object>) updRes.get('rows');
        Map<String, Object> updRow0 = (Map<String, Object>) updRows[0];
        List<Object> updDiffs = (List<Object>) updRow0.get('diffs');
        Boolean foundNameDiff = false;
        for (Object dObj : updDiffs) {
            Map<String, Object> d = (Map<String, Object>) dObj;
            if (d.get('apiName') == 'Name') {
                foundNameDiff = true;
                System.assertEquals('Original Account Name', d.get('beforeValue'));
                System.assertEquals('Modified Account Name', d.get('afterValue'));
                System.assertEquals('USER_INPUT', d.get('changeSource'));
                System.assertEquals(true, d.get('changed'));
            }
        }
        System.assert(foundNameDiff, 'Expected Name field diff');

        // Delete simulation
        String delJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'delete',
            'objectApiName' => 'Account',
            'records' => new List<Object>{ new Map<String, Object>{ 'Id' => acc.Id } }
        });
        String delResStr = OrgCockpitSimulatorController.simulateDml(delJson);
        Map<String, Object> delRes = (Map<String, Object>) JSON.deserializeUntyped(delResStr);
        List<Object> delRows = (List<Object>) delRes.get('rows');
        System.assertEquals('Deleted', ((Map<String, Object>) delRows[0]).get('action'));
        Test.stopTest();

        Account reloaded = [SELECT Id, Name, Industry FROM Account WHERE Id = :acc.Id];
        System.assertEquals('Original Account Name', reloaded.Name);
        System.assertEquals('Finance', reloaded.Industry);
    }

    @IsTest
    static void testUpsertAndPartialFailureDryRun() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        Account existing = new Account(Name = 'Upsert Existing');
        insert existing;

        String upsertJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'upsert',
            'objectApiName' => 'Account',
            'allOrNone' => false,
            'rowNumbers' => new List<Object>{ 1, 2, 3 },
            'records' => new List<Object>{
                new Map<String, Object>{ 'Id' => existing.Id, 'Name' => 'Upsert Existing Updated' },
                new Map<String, Object>{ 'Name' => 'Upsert New Created' },
                new Map<String, Object>{ 'Industry' => 'Banking' } // Missing required Name -> fails
            }
        });

        Test.startTest();
        String resStr = OrgCockpitSimulatorController.simulateDml(upsertJson);
        Test.stopTest();

        Map<String, Object> res = (Map<String, Object>) JSON.deserializeUntyped(resStr);
        Map<String, Object> summary = (Map<String, Object>) res.get('summary');
        System.assertEquals(3, Integer.valueOf(summary.get('total')));
        System.assertEquals(2, Integer.valueOf(summary.get('succeeded')));
        System.assertEquals(1, Integer.valueOf(summary.get('failed')));

        List<Object> rows = (List<Object>) res.get('rows');
        System.assertEquals('Updated', ((Map<String, Object>) rows[0]).get('action'));
        System.assertEquals('Created', ((Map<String, Object>) rows[1]).get('action'));
        System.assertEquals(false, ((Map<String, Object>) rows[2]).get('success'));
        List<Object> errs = (List<Object>) ((Map<String, Object>) rows[2]).get('errors');
        System.assert(errs.size() > 0, 'Expected validation error on row missing Name');

        System.assertEquals('Upsert Existing', [SELECT Name FROM Account WHERE Id = :existing.Id].Name);
        System.assertEquals(0, [SELECT COUNT() FROM Account WHERE Name = 'Upsert New Created']);
    }

    @IsTest
    static void testContactParentRollupSnapshotAndValidationGuards() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        Account parentAcc = new Account(Name = 'Parent Rollup Account');
        insert parentAcc;

        String contactJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'insert',
            'objectApiName' => 'Contact',
            'includeParentRollups' => true,
            'relatedDmlTargets' => new List<Object>{
                new Map<String, Object>{ 'objectApiName' => 'Account', 'operations' => new List<Object>{ 'Update' } },
                new Map<String, Object>{ 'objectApiName' => 'Task', 'operations' => new List<Object>{ 'Insert' } }
            },
            'records' => new List<Object>{
                new Map<String, Object>{ 'LastName' => 'Tester', 'AccountId' => parentAcc.Id }
            }
        });
        String resStr = OrgCockpitSimulatorController.simulateDml(contactJson);
        Map<String, Object> res = (Map<String, Object>) JSON.deserializeUntyped(resStr);
        System.assertEquals(true, res.get('rolledBack'));
        System.assert(res.containsKey('affectedRelatedRecords'));
        System.assertEquals(0, [SELECT COUNT() FROM Contact WHERE AccountId = :parentAcc.Id]);

        Boolean threwBlank = false;
        try {
            OrgCockpitSimulatorController.simulateDml('');
        } catch (AuraHandledException ex) {
            threwBlank = true;
        }
        System.assert(threwBlank, 'Expected AuraHandledException on blank JSON');

        Boolean threwInvalidOp = false;
        try {
            OrgCockpitSimulatorController.simulateDml(JSON.serialize(new Map<String, Object>{
                'operation' => 'merge',
                'objectApiName' => 'Account',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
            }));
        } catch (AuraHandledException ex) {
            threwInvalidOp = true;
        }
        System.assert(threwInvalidOp, 'Expected AuraHandledException on invalid operation');

        Boolean threwPerm = false;
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = false;
        Profile p = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];
        User u = new User(
            Alias = 'simstd',
            Email = 'simstd@orgcockpit.example.com',
            EmailEncodingKey = 'UTF-8',
            LastName = 'Testing',
            LanguageLocaleKey = 'en_US',
            LocaleSidKey = 'en_US',
            ProfileId = p.Id,
            TimeZoneSidKey = 'America/Los_Angeles',
            UserName = 'simstd' + DateTime.now().getTime() + '@orgcockpit.example.com'
        );
        System.runAs(u) {
            try {
                OrgCockpitSimulatorController.simulateDml(contactJson);
            } catch (AuraHandledException ex) {
                threwPerm = true;
            }
        }
        System.assert(threwPerm, 'Expected AuraHandledException when OrgCockpit_Access is missing');
    }

    @IsTest
    static void testTypedExternalIdQueryHelper() {
        User current = [SELECT Id, Username FROM User WHERE Id = :UserInfo.getUserId() LIMIT 1];
        List<SObject> byString = OrgCockpitSimulatorController.queryExistingByExternalId(
            'User',
            new List<String>{ 'Id', 'Username' },
            User.Username,
            new List<SObject>{ new User(Username = current.Username) }
        );
        System.assertEquals(1, byString.size(), 'String external/idLookup bind should execute without ANY bind error');
        System.assertEquals(current.Id, byString[0].Id);

        Account acc = new Account(Name = 'Typed ExtId Account');
        insert acc;
        List<SObject> byId = OrgCockpitSimulatorController.queryExistingByExternalId(
            'Account',
            new List<String>{ 'Id', 'Name' },
            Account.Id,
            new List<SObject>{ new Account(Id = acc.Id) }
        );
        System.assertEquals(1, byId.size());
        System.assertEquals(acc.Id, byId[0].Id);
    }
}
