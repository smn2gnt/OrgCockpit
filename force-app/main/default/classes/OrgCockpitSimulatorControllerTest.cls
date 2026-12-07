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
                new Map<String, Object>{ 'FirstName' => 'Sim', 'LastName' => 'Tester', 'AccountId' => parentAcc.Id }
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

    private static void assertThrowsAura(String reqJson, String msg) {
        Boolean threw = false;
        try {
            OrgCockpitSimulatorController.simulateDml(reqJson);
        } catch (AuraHandledException ex) {
            threw = true;
        }
        System.assert(threw, msg);
    }

    @IsTest
    static void testValidationAndPermissionGuards() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        assertThrowsAura('{bad-json', 'Expected AuraHandledException for malformed JSON');
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => '',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
            }),
            'Expected AuraHandledException for blank objectApiName'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'NoSuchSObject__xyz',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
            }),
            'Expected AuraHandledException for unknown SObject'
        );

        Profile stdProfile = [SELECT Id FROM Profile WHERE Name = 'Standard User' LIMIT 1];
        User stdUser = new User(
            Alias = 'simgrd',
            Email = 'simgrd@orgcockpit.example.com',
            EmailEncodingKey = 'UTF-8',
            LastName = 'SimGuard',
            LanguageLocaleKey = 'en_US',
            LocaleSidKey = 'en_US',
            ProfileId = stdProfile.Id,
            TimeZoneSidKey = 'America/Los_Angeles',
            UserName = 'simgrd' + DateTime.now().getTime() + '@orgcockpit.example.com'
        );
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
                        'operation' => 'insert',
                        'objectApiName' => inaccessibleObj,
                        'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
                    }),
                    'Expected AuraHandledException on inaccessible SObject'
                );
            }
        }

        String readOnlyObj = null;
        for (Schema.SObjectType sot : Schema.getGlobalDescribe().values()) {
            Schema.DescribeSObjectResult d = sot.getDescribe();
            if (d.isAccessible() && !d.isCreateable() && !d.isUpdateable() && !d.isDeletable()) {
                readOnlyObj = d.getName();
                break;
            }
        }
        if (readOnlyObj != null) {
            for (String op : new List<String>{ 'insert', 'update', 'upsert', 'delete' }) {
                assertThrowsAura(
                    JSON.serialize(new Map<String, Object>{
                        'operation' => op,
                        'objectApiName' => readOnlyObj,
                        'records' => new List<Object>{ new Map<String, Object>{ 'Id' => '001000000000001AAA' } }
                    }),
                    'Expected AuraHandledException on read-only object for ' + op
                );
            }
        }

        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'Account',
                'records' => 'not-a-list'
            }),
            'Expected AuraHandledException when records is not a list'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'Account',
                'records' => new List<Object>()
            }),
            'Expected AuraHandledException when records is empty'
        );

        List<Object> tooMany = new List<Object>();
        for (Integer i = 0; i < 201; i++) {
            tooMany.add(new Map<String, Object>{ 'Name' => 'Acc ' + i });
        }
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'Account',
                'records' => tooMany
            }),
            'Expected AuraHandledException when records exceed 200'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'Account',
                'records' => new List<Object>{ 'bad-item' }
            }),
            'Expected AuraHandledException when record item is not an object'
        );

        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'upsert',
                'objectApiName' => 'Account',
                'externalIdField' => 'NoSuchField__xyz',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
            }),
            'Expected AuraHandledException for unknown externalIdField'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'upsert',
                'objectApiName' => 'Account',
                'externalIdField' => 'Industry',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X' } }
            }),
            'Expected AuraHandledException for non-externalId field'
        );
        assertThrowsAura(
            JSON.serialize(new Map<String, Object>{
                'operation' => 'insert',
                'objectApiName' => 'Account',
                'records' => new List<Object>{ new Map<String, Object>{ 'Name' => 'X', 'AnnualRevenue' => 'not-a-number' } }
            }),
            'Expected AuraHandledException for field coercion failure'
        );
    }

    @IsTest
    static void testUpsertExternalIdUnhandledExceptionAndNormalization() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        Contact con = new Contact(FirstName = 'Ext', LastName = 'ExtUpsert', Email = 'extupsert@orgcockpit.example.com');
        insert con;

        // Upsert using Contact.Email (isIdLookup == true), nested relationship map, attributes skip, bad rowNumber
        String extUpsertJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'upsert',
            'objectApiName' => 'Contact',
            'externalIdField' => 'Email',
            'allOrNone' => false,
            'rowNumbers' => new List<Object>{ 'bad-row-num' },
            'records' => new List<Object>{
                new Map<String, Object>{
                    'attributes' => new Map<String, Object>{ 'type' => 'Contact' },
                    'Email' => 'extupsert@orgcockpit.example.com',
                    'FirstName' => 'Ext',
                    'LastName' => 'ExtUpsertUpdated',
                    'Account' => new Map<String, Object>{ 'Name' => 'NestedAcc' }
                }
            }
        });
        Map<String, Object> extRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitSimulatorController.simulateDml(extUpsertJson)
        );
        System.assertEquals(true, extRes.get('rolledBack'));

        // allOrNone = true throwing DmlException inside Savepoint
        String allOrNoneFailJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'insert',
            'objectApiName' => 'Account',
            'allOrNone' => true,
            'records' => new List<Object>{ new Map<String, Object>{ 'Industry' => 'Banking' } }
        });
        Map<String, Object> failRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitSimulatorController.simulateDml(allOrNoneFailJson)
        );
        System.assertEquals(true, failRes.get('rolledBack'));
        System.assertNotEquals('', String.valueOf(failRes.get('unhandledException')));
        List<Object> failRows = (List<Object>) failRes.get('rows');
        List<Object> failErrs = (List<Object>) ((Map<String, Object>) failRows[0]).get('errors');
        System.assertEquals('UNHANDLED_EXCEPTION', ((Map<String, Object>) failErrs[0]).get('statusCode'));

        // Opportunity insert exercises FORMULA_ROLLUP (ExpectedRevenue) and AUTOMATION_OVERRIDE (trimmed Name)
        String stageName = null;
        for (Schema.PicklistEntry pe : Opportunity.StageName.getDescribe().getPicklistValues()) {
            if (pe.isActive()) {
                stageName = pe.getValue();
                break;
            }
        }
        String oppJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'insert',
            'objectApiName' => 'Opportunity',
            'records' => new List<Object>{
                new Map<String, Object>{
                    'Name' => '  Trimmed Opp  ',
                    'StageName' => stageName,
                    'CloseDate' => String.valueOf(Date.today().addDays(30)),
                    'Amount' => 1000,
                    'Probability' => 50
                }
            }
        });
        Map<String, Object> oppRes = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitSimulatorController.simulateDml(oppJson)
        );
        System.assertEquals(true, oppRes.get('rolledBack'));
        Map<String, Object> oppSummary = (Map<String, Object>) oppRes.get('summary');
        System.assertEquals(1, Integer.valueOf(oppSummary.get('succeeded')));
    }

    @IsTest
    static void testCascadeDeleteAndRelatedTargetsEndToEnd() {
        OrgCockpitSimulatorController.bypassPermissionCheckForTest = true;

        Account acc = new Account(Name = 'Cascade Delete Parent');
        insert acc;
        Contact child = new Contact(FirstName = 'Cascade', LastName = 'Child', AccountId = acc.Id);
        insert child;

        String delJson = JSON.serialize(new Map<String, Object>{
            'operation' => 'delete',
            'objectApiName' => 'Account',
            'includeParentRollups' => true,
            'relatedDmlTargets' => new List<Object>{
                'not-a-map',
                new Map<String, Object>{ 'objectApiName' => '' },
                new Map<String, Object>{ 'objectApiName' => 'NoSuchObject__xyz' },
                new Map<String, Object>{ 'objectApiName' => 'FakePlatformEvent__e' },
                new Map<String, Object>{ 'objectApiName' => 'Contact', 'operations' => new List<Object>{ 'Delete' } },
                new Map<String, Object>{ 'objectApiName' => 'Contact', 'operations' => new List<Object>{ 'Insert' } },
                new Map<String, Object>{ 'objectApiName' => 'Task', 'operations' => new List<Object>{ 'Upsert' } },
                new Map<String, Object>{ 'objectApiName' => 'Opportunity', 'operations' => new List<Object>() }
            },
            'records' => new List<Object>{ new Map<String, Object>{ 'Id' => acc.Id } }
        });

        Map<String, Object> res = (Map<String, Object>) JSON.deserializeUntyped(
            OrgCockpitSimulatorController.simulateDml(delJson)
        );
        System.assertEquals(true, res.get('rolledBack'));
        System.assertEquals(1, [SELECT COUNT() FROM Account WHERE Id = :acc.Id]);
        System.assertEquals(1, [SELECT COUNT() FROM Contact WHERE Id = :child.Id]);
    }

    @IsTest
    static void testExternalIdQueryAndHelperBranches() {
        System.assertEquals(0, OrgCockpitSimulatorController.queryExistingByExternalId('Account', new List<String>{ 'Id' }, null, null).size());

        Account acc = new Account(Name = 'Helper Ext Acc', AnnualRevenue = 12345);
        insert acc;

        List<SObject> byDec = OrgCockpitSimulatorController.queryExistingByExternalId(
            'Account',
            new List<String>{ 'Id', 'AnnualRevenue' },
            Account.AnnualRevenue,
            new List<SObject>{ new Account(AnnualRevenue = 12345) }
        );
        System.assert(!byDec.isEmpty());

        System.assertEquals(
            0,
            OrgCockpitSimulatorController.queryExistingByExternalId(
                'Account',
                new List<String>{ 'Id' },
                Account.AnnualRevenue,
                new List<SObject>{ new Account() }
            ).size()
        );
        System.assertEquals(
            0,
            OrgCockpitSimulatorController.queryExistingByExternalId(
                'Account',
                new List<String>{ 'Id' },
                Account.Id,
                new List<SObject>{ new Account() }
            ).size()
        );
        System.assertEquals(
            0,
            OrgCockpitSimulatorController.queryExistingByExternalId(
                'User',
                new List<String>{ 'Id' },
                User.Username,
                new List<SObject>{ new User() }
            ).size()
        );

        System.assertEquals(new List<String>{ 'Id' }, OrgCockpitSimulatorController.selectQueryFields(new List<OrgCockpitSimulatorController.FieldMeta>(), new Set<String>(), 'Account'));

        OrgCockpitSimulatorController.FieldMeta fm1 = new OrgCockpitSimulatorController.FieldMeta();
        fm1.apiName = 'Name';
        fm1.label = 'Account Name';
        fm1.typeName = 'string';
        fm1.isCalculated = false;
        fm1.isCustom = false;
        OrgCockpitSimulatorController.FieldMeta fmDup = new OrgCockpitSimulatorController.FieldMeta();
        fmDup.apiName = 'name';
        fmDup.label = 'Account Name';
        fmDup.typeName = 'string';
        fmDup.isCalculated = false;
        fmDup.isCustom = false;
        List<String> selectedFields = OrgCockpitSimulatorController.selectQueryFields(
            new List<OrgCockpitSimulatorController.FieldMeta>{ fm1, fmDup },
            new Set<String>(),
            'Account'
        );
        System.assertEquals(1, selectedFields.size());

        System.assertEquals(0, OrgCockpitSimulatorController.queryRecordsByIds('Account', new List<String>{ 'Id' }, new Set<Id>()).size());
        System.assertEquals(0, OrgCockpitSimulatorController.convertErrors(null).size());

        System.assertEquals(true, OrgCockpitSimulatorController.valuesEqual(null, null));
        System.assertEquals(true, OrgCockpitSimulatorController.valuesEqual(null, ''));
        System.assertEquals(false, OrgCockpitSimulatorController.valuesEqual(null, 'x'));
        System.assertEquals(true, OrgCockpitSimulatorController.valuesEqual(10, Decimal.valueOf('10.00')));
        System.assertEquals(false, OrgCockpitSimulatorController.valuesEqual(10, 'abc'));
        System.assertEquals(true, OrgCockpitSimulatorController.valuesEqual(true, 'TRUE'));
        System.assertEquals(false, OrgCockpitSimulatorController.valuesEqual('a', 'b'));

        System.assertEquals(null, OrgCockpitSimulatorController.formatValue(null));
        System.assert(OrgCockpitSimulatorController.formatValue(Datetime.now()).endsWith('Z'));
        System.assert(OrgCockpitSimulatorController.formatValue(Date.today()).startsWith(String.valueOf(Date.today())));
        System.assertEquals('text', OrgCockpitSimulatorController.formatValue('text'));

        Map<String, Object> mockLimits = new Map<String, Object>{
            'publishImmediateDml' => new Map<String, Object>{ 'used' => 2 },
            'callouts' => new Map<String, Object>{ 'used' => 1 }
        };
        List<Map<String, Object>> warnings = OrgCockpitSimulatorController.buildSideEffectWarnings(mockLimits);
        System.assertEquals(3, warnings.size());

        OrgCockpitSimulatorController.FieldMeta fmCalc = new OrgCockpitSimulatorController.FieldMeta();
        fmCalc.apiName = 'ExpectedRevenue';
        fmCalc.label = 'Expected Revenue';
        fmCalc.typeName = 'currency';
        fmCalc.isCalculated = true;
        fmCalc.isCustom = false;

        OrgCockpitSimulatorController.FieldMeta fmDesc = new OrgCockpitSimulatorController.FieldMeta();
        fmDesc.apiName = 'Description';
        fmDesc.label = 'Description';
        fmDesc.typeName = 'textarea';
        fmDesc.isCalculated = false;
        fmDesc.isCustom = false;

        OrgCockpitSimulatorController.FieldMeta fmAuto = new OrgCockpitSimulatorController.FieldMeta();
        fmAuto.apiName = 'Industry';
        fmAuto.label = 'Industry';
        fmAuto.typeName = 'picklist';
        fmAuto.isCalculated = false;
        fmAuto.isCustom = false;

        OrgCockpitSimulatorController.FieldMeta fmSys = new OrgCockpitSimulatorController.FieldMeta();
        fmSys.apiName = 'OwnerId';
        fmSys.label = 'Owner';
        fmSys.typeName = 'reference';
        fmSys.isCalculated = false;
        fmSys.isCustom = false;

        Map<String, OrgCockpitSimulatorController.FieldMeta> fmMap = new Map<String, OrgCockpitSimulatorController.FieldMeta>{
            'expectedrevenue' => fmCalc,
            'description' => fmDesc,
            'industry' => fmAuto,
            'ownerid' => fmSys
        };

        Account bAcc = new Account(Name = 'Old', Industry = 'Finance', Description = 'Keep');
        Account aAcc = new Account(Name = 'Old', Industry = 'Tech', Description = 'TriggerChanged', OwnerId = UserInfo.getUserId());
        List<Map<String, Object>> updDiffs = OrgCockpitSimulatorController.computeRowDiffs(
            'update',
            'Updated',
            new List<String>{ 'Name', 'Industry', 'Description', 'OwnerId' },
            fmMap,
            bAcc,
            aAcc,
            new Set<String>{ 'name', 'industry' },
            new Map<String, Object>{ 'name' => 'Old', 'industry' => 'Retail' }
        );
        System.assert(updDiffs.size() >= 3);

        List<Map<String, Object>> insDiffs = OrgCockpitSimulatorController.computeRowDiffs(
            'insert',
            'Created',
            new List<String>{ 'OwnerId', 'Description' },
            fmMap,
            null,
            new Account(OwnerId = UserInfo.getUserId()),
            new Set<String>(),
            new Map<String, Object>()
        );
        System.assertEquals(1, insDiffs.size());
        System.assertEquals('DEFAULT_VALUE', insDiffs[0].get('changeSource'));
    }

    @IsTest
    static void testParentRollupAndRelatedCaptureHelpers() {
        Account beforeRec = new Account(Name = 'Before', Industry = 'Finance', AnnualRevenue = 100);
        insert beforeRec;
        Account afterRec = new Account(Id = beforeRec.Id, Name = 'After', Industry = 'Tech', AnnualRevenue = 200);

        OrgCockpitSimulatorController.ParentSnapshot ps = new OrgCockpitSimulatorController.ParentSnapshot();
        ps.parentObjectName = 'Account';
        ps.relationshipField = 'AccountId';
        ps.isMasterDetail = true;
        ps.calcFieldNames = new List<String>{ 'AnnualRevenue' };
        ps.watchedFieldNames = new List<String>{ 'Industry', 'AnnualRevenue' };
        ps.displayField = 'Name';
        ps.beforeById = new Map<Id, SObject>{ beforeRec.Id => beforeRec };
        ps.afterById = new Map<Id, SObject>{ beforeRec.Id => afterRec };

        List<Map<String, Object>> rollupDiffs = OrgCockpitSimulatorController.computeParentRollupDiffs(
            new List<OrgCockpitSimulatorController.ParentSnapshot>{ ps }
        );
        System.assertEquals(1, rollupDiffs.size());

        List<Map<String, Object>> affected = OrgCockpitSimulatorController.buildAffectedRelatedRecords(
            new List<OrgCockpitSimulatorController.ParentSnapshot>{ ps },
            new List<Map<String, Object>>{
                new Map<String, Object>{ 'recordId' => String.valueOf(beforeRec.Id), 'action' => 'Updated' },
                new Map<String, Object>{ 'recordId' => '003000000000001AAA', 'action' => 'Inserted' }
            }
        );
        System.assertEquals(2, affected.size());

        // Exercise captureRelatedBeforeBaselines and captureRelatedAfterChanges across Insert, Update, Delete
        Datetime windowStart = Datetime.now().addSeconds(-5);
        Account accExisting = new Account(Name = 'Related Existing', Description = 'Before');
        Account accToDelete = new Account(Name = 'Related Delete Target');
        insert new List<Account>{ accExisting, accToDelete };

        List<OrgCockpitSimulatorController.RelatedTargetConfig> targets = OrgCockpitSimulatorController.parseRelatedTargets(
            new List<Object>{
                new Map<String, Object>{
                    'objectApiName' => 'Account',
                    'operations' => new List<Object>{ 'Insert', 'Update', 'Delete' }
                }
            }
        );
        OrgCockpitSimulatorController.captureRelatedBeforeBaselines(targets, windowStart, UserInfo.getUserId());

        List<Map<String, Object>> captured = new List<Map<String, Object>>();
        Savepoint sp = Database.setSavepoint();
        try {
            Account accNew = new Account(Name = 'Related New', Industry = 'Energy');
            insert accNew;
            accExisting.Description = 'Changed in sim';
            update accExisting;
            delete accToDelete;

            captured = OrgCockpitSimulatorController.captureRelatedAfterChanges(
                targets,
                windowStart,
                UserInfo.getUserId(),
                'Account',
                new Set<Id>()
            );
        } finally {
            Database.rollback(sp);
        }

        Set<String> actions = new Set<String>();
        for (Map<String, Object> entry : captured) {
            actions.add(String.valueOf(entry.get('action')));
        }
        System.assert(actions.contains('Inserted'), 'Expected Inserted related record');
        System.assert(actions.contains('Updated'), 'Expected Updated related record');
    }
}
