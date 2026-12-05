public with sharing class OrgCockpitSimulatorController {
    @TestVisible
    private static Boolean bypassPermissionCheckForTest = false;

    private static final Integer MAX_RECORDS_PER_TX = 200;
    private static final Integer MAX_SOQL_LEN = 75000;
    private static final Integer MAX_PARENT_ROLLUP_BATCH = 25;
    private static final Integer MAX_PARENT_OBJECTS = 3;

    private static final Set<String> SYSTEM_DEFAULT_FIELDS = new Set<String>{
        'id',
        'createddate',
        'createdbyid',
        'lastmodifieddate',
        'lastmodifiedbyid',
        'systemmodstamp',
        'ownerid',
        'isdeleted',
        'currencyisocode'
    };

    private class FieldMeta {
        public String apiName;
        public String label;
        public String typeName;
        public Boolean isCalculated;
        public Boolean isCustom;
        public Boolean isAutoNumber;
        public Boolean isUpdateable;
    }

    private class LimitSnapshot {
        public Integer queries;
        public Integer queryRows;
        public Integer dmlStatements;
        public Integer dmlRows;
        public Integer cpuTimeMs;
        public Integer heapSizeBytes;
        public Integer callouts;
        public Integer publishImmediateDml;
        public Integer futureCalls;
        public Integer queueableJobs;
        public Integer emailInvocations;
    }

    private class ParentSnapshot {
        public String parentObjectName;
        public String relationshipField;
        public List<String> calcFieldNames;
        public String displayField;
        public Map<Id, SObject> beforeById;
        public Map<Id, SObject> afterById;
    }

    private static void enforceAccess() {
        if (Test.isRunningTest() && bypassPermissionCheckForTest) {
            return;
        }
        if (!FeatureManagement.checkPermission('OrgCockpit_Access')) {
            throw new AuraHandledException('Access denied: OrgCockpit_Access custom permission is required.');
        }
    }

    @AuraEnabled
    public static String simulateDml(String requestJson) {
        enforceAccess();
        if (String.isBlank(requestJson)) {
            throw new AuraHandledException('Simulation request payload cannot be blank.');
        }

        Map<String, Object> req;
        try {
            req = (Map<String, Object>) JSON.deserializeUntyped(requestJson);
        } catch (Exception ex) {
            throw new AuraHandledException('Invalid simulation JSON payload: ' + ex.getMessage());
        }

        String operation = String.valueOf(req.get('operation') == null ? '' : req.get('operation')).trim().toLowerCase();
        if (operation != 'insert' && operation != 'update' && operation != 'upsert' && operation != 'delete') {
            throw new AuraHandledException('Invalid simulation operation. Expected insert, update, upsert, or delete.');
        }

        String requestedObj = String.valueOf(req.get('objectApiName') == null ? '' : req.get('objectApiName')).trim();
        if (String.isBlank(requestedObj)) {
            throw new AuraHandledException('objectApiName is required.');
        }

        Schema.SObjectType sObjType = Schema.getGlobalDescribe().get(requestedObj);
        if (sObjType == null) {
            throw new AuraHandledException('Unknown SObject type: ' + requestedObj);
        }

        Schema.DescribeSObjectResult dsr = sObjType.getDescribe();
        String canonicalObjectName = dsr.getName();

        if (!dsr.isAccessible()) {
            throw new AuraHandledException('Insufficient read access on ' + canonicalObjectName + '.');
        }
        if (operation == 'insert' && !dsr.isCreateable()) {
            throw new AuraHandledException('Insufficient create permission on ' + canonicalObjectName + '.');
        }
        if (operation == 'update' && !dsr.isUpdateable()) {
            throw new AuraHandledException('Insufficient update permission on ' + canonicalObjectName + '.');
        }
        if (operation == 'upsert' && (!dsr.isCreateable() || !dsr.isUpdateable())) {
            throw new AuraHandledException('Insufficient create/update permission for upsert on ' + canonicalObjectName + '.');
        }
        if (operation == 'delete' && !dsr.isDeletable()) {
            throw new AuraHandledException('Insufficient delete permission on ' + canonicalObjectName + '.');
        }

        Object rawRecordsObj = req.get('records');
        if (!(rawRecordsObj instanceof List<Object>)) {
            throw new AuraHandledException('records array is required.');
        }
        List<Object> rawRecords = (List<Object>) rawRecordsObj;
        if (rawRecords.isEmpty()) {
            throw new AuraHandledException('At least 1 record is required to simulate.');
        }
        if (rawRecords.size() > MAX_RECORDS_PER_TX) {
            throw new AuraHandledException('A single transaction simulation supports at most ' + MAX_RECORDS_PER_TX + ' records.');
        }

        String externalIdFieldReq = req.get('externalIdField') == null ? '' : String.valueOf(req.get('externalIdField')).trim();
        Boolean allOrNone = req.get('allOrNone') == true;
        Boolean includeParentRollups = req.get('includeParentRollups') == null ? true : (req.get('includeParentRollups') == true);
        String txId = req.get('txId') == null ? '' : String.valueOf(req.get('txId')).trim();
        if (String.isBlank(txId)) {
            txId = 'SIM_' + String.valueOf(System.currentTimeMillis());
        }

        List<Object> rawRowNumbers = req.get('rowNumbers') instanceof List<Object> ? (List<Object>) req.get('rowNumbers') : null;

        Map<String, Schema.SObjectField> fieldsMap = dsr.fields.getMap();
        Schema.SObjectField externalIdToken = null;
        String canonicalExtIdField = '';
        if (operation == 'upsert' && String.isNotBlank(externalIdFieldReq) && externalIdFieldReq.toLowerCase() != 'id') {
            Schema.SObjectField extCandidate = fieldsMap.get(externalIdFieldReq);
            if (extCandidate == null) {
                throw new AuraHandledException('External ID field "' + externalIdFieldReq + '" was not found on ' + canonicalObjectName + '.');
            }
            Schema.DescribeFieldResult extDfr = extCandidate.getDescribe();
            if (!extDfr.isExternalId() && !extDfr.isIdLookup()) {
                throw new AuraHandledException('Field "' + extDfr.getName() + '" is not an External ID or ID Lookup field.');
            }
            externalIdToken = extCandidate;
            canonicalExtIdField = extDfr.getName();
        }

        // Build field describe catalog and relationship lookup map
        Map<String, FieldMeta> fieldMetaByLower = new Map<String, FieldMeta>();
        Map<String, String> relNameToTargetObj = new Map<String, String>();
        List<FieldMeta> accessibleFields = new List<FieldMeta>();

        for (Schema.SObjectField sof : fieldsMap.values()) {
            Schema.DescribeFieldResult dfr = sof.getDescribe();
            if (String.isNotBlank(dfr.getRelationshipName()) && !dfr.getReferenceTo().isEmpty()) {
                relNameToTargetObj.put(
                    dfr.getRelationshipName().toLowerCase(),
                    dfr.getReferenceTo()[0].getDescribe().getName()
                );
            }
            if (!dfr.isAccessible()) {
                continue;
            }
            Schema.DisplayType dt = dfr.getType();
            if (dt == Schema.DisplayType.BASE64 || dt == Schema.DisplayType.ADDRESS || dt == Schema.DisplayType.LOCATION) {
                continue;
            }
            FieldMeta fm = new FieldMeta();
            fm.apiName = dfr.getName();
            fm.label = dfr.getLabel();
            fm.typeName = String.valueOf(dt).toLowerCase();
            fm.isCalculated = dfr.isCalculated();
            fm.isCustom = dfr.isCustom();
            fm.isAutoNumber = dfr.isAutoNumber();
            fm.isUpdateable = dfr.isUpdateable();
            accessibleFields.add(fm);
            fieldMetaByLower.put(fm.apiName.toLowerCase(), fm);
        }

        // Normalize records and track submitted field names/values
        List<Map<String, Object>> normalizedRecords = new List<Map<String, Object>>();
        List<Set<String>> inputFieldNamesLowerByRow = new List<Set<String>>();
        List<Map<String, Object>> inputValuesLowerByRow = new List<Map<String, Object>>();
        List<Integer> rowNumbers = new List<Integer>();

        for (Integer i = 0; i < rawRecords.size(); i++) {
            Object item = rawRecords[i];
            if (!(item instanceof Map<String, Object>)) {
                throw new AuraHandledException('Record at index ' + i + ' must be an object.');
            }
            Map<String, Object> recMap = (Map<String, Object>) item;
            Map<String, Object> normalized = new Map<String, Object>();
            Set<String> inputFieldsLower = new Set<String>();
            Map<String, Object> inputValsLower = new Map<String, Object>();

            for (String key : recMap.keySet()) {
                if (key == 'attributes') {
                    continue;
                }
                Object val = recMap.get(key);
                if (val instanceof Map<String, Object>) {
                    Map<String, Object> nested = new Map<String, Object>((Map<String, Object>) val);
                    if (!nested.containsKey('attributes') && relNameToTargetObj.containsKey(key.toLowerCase())) {
                        nested.put('attributes', new Map<String, Object>{ 'type' => relNameToTargetObj.get(key.toLowerCase()) });
                    }
                    normalized.put(key, nested);
                } else {
                    normalized.put(key, val);
                }
                String lowerKey = key.toLowerCase();
                if (lowerKey != 'id') {
                    inputFieldsLower.add(lowerKey);
                    inputValsLower.put(lowerKey, val);
                }
            }
            normalized.put('attributes', new Map<String, Object>{ 'type' => canonicalObjectName });
            normalizedRecords.add(normalized);
            inputFieldNamesLowerByRow.add(inputFieldsLower);
            inputValuesLowerByRow.add(inputValsLower);

            Integer rowNum = i + 1;
            if (rawRowNumbers != null && i < rawRowNumbers.size() && rawRowNumbers[i] != null) {
                try {
                    rowNum = Integer.valueOf(String.valueOf(rawRowNumbers[i]));
                } catch (Exception ignored) {
                    rowNum = i + 1;
                }
            }
            rowNumbers.add(rowNum);
        }

        // Deserialize into concrete typed SObject list so Database.upsert works dynamically
        List<SObject> typedRecords;
        try {
            String serializedRecs = JSON.serialize(normalizedRecords);
            Type listType = Type.forName('List<' + canonicalObjectName + '>');
            if (listType != null) {
                typedRecords = (List<SObject>) JSON.deserialize(serializedRecs, listType);
            } else if (operation == 'upsert') {
                throw new AuraHandledException('Unable to resolve concrete list type for upsert on ' + canonicalObjectName);
            } else {
                typedRecords = (List<SObject>) JSON.deserialize(serializedRecs, List<SObject>.class);
            }
        } catch (AuraHandledException ahe) {
            throw ahe;
        } catch (Exception ex) {
            throw new AuraHandledException('Failed to coerce records for ' + canonicalObjectName + ': ' + ex.getMessage());
        }

        // Build query field list (respecting SOQL length safety)
        Set<String> allSubmittedLower = new Set<String>();
        for (Set<String> s : inputFieldNamesLowerByRow) {
            allSubmittedLower.addAll(s);
        }
        List<String> queryFieldNames = selectQueryFields(accessibleFields, allSubmittedLower, canonicalObjectName);

        // Pre-Savepoint Before Snapshot (does not consume simulated governor limits)
        Map<Id, SObject> beforeById = new Map<Id, SObject>();
        Map<String, SObject> beforeByExtVal = new Map<String, SObject>();
        if (operation == 'update' || operation == 'delete' || (operation == 'upsert' && externalIdToken == null)) {
            Set<Id> targetIds = new Set<Id>();
            for (SObject rec : typedRecords) {
                if (rec.Id != null) {
                    targetIds.add(rec.Id);
                }
            }
            if (!targetIds.isEmpty()) {
                beforeById = queryRecordsByIds(canonicalObjectName, queryFieldNames, targetIds);
            }
        } else if (operation == 'upsert' && externalIdToken != null) {
            List<Object> extVals = new List<Object>();
            for (SObject rec : typedRecords) {
                Object ev = rec.get(canonicalExtIdField);
                if (ev != null) {
                    extVals.add(ev);
                }
            }
            if (!extVals.isEmpty()) {
                String extQuery = 'SELECT ' + String.join(queryFieldNames, ', ') +
                    ' FROM ' + canonicalObjectName +
                    ' WHERE ' + canonicalExtIdField + ' IN :extVals';
                for (SObject existing : Database.query(extQuery)) {
                    Object ev = existing.get(canonicalExtIdField);
                    if (ev != null) {
                        beforeByExtVal.put(String.valueOf(ev), existing);
                    }
                    beforeById.put(existing.Id, existing);
                }
            }
        }

        // Master-Detail parent rollup before-snapshot for small batches
        List<ParentSnapshot> parentSnapshots = new List<ParentSnapshot>();
        if (includeParentRollups && typedRecords.size() <= MAX_PARENT_ROLLUP_BATCH) {
            parentSnapshots = captureParentBeforeSnapshots(dsr, typedRecords, beforeById);
        }

        // Execute DML inside Savepoint + Rollback
        List<Database.SaveResult> saveResults = null;
        List<Database.UpsertResult> upsertResults = null;
        List<Database.DeleteResult> deleteResults = null;
        Map<Id, SObject> afterById = new Map<Id, SObject>();
        LimitSnapshot beforeLim = null;
        LimitSnapshot afterDmlLim = null;
        Long dmlDurationMs = 0;
        String unhandledException = '';
        String unhandledStackTrace = '';

        Savepoint sp = Database.setSavepoint();
        try {
            // Snapshot baseline AFTER setSavepoint() so the savepoint statement itself is excluded
            beforeLim = captureLimits();
            Long startedAt = System.currentTimeMillis();
            System.debug(LoggingLevel.INFO, 'ORGCOCKPIT_SIM_BEGIN:' + txId);

            if (operation == 'insert') {
                saveResults = Database.insert(typedRecords, allOrNone);
            } else if (operation == 'update') {
                saveResults = Database.update(typedRecords, allOrNone);
            } else if (operation == 'upsert') {
                if (externalIdToken != null) {
                    upsertResults = Database.upsert(typedRecords, externalIdToken, allOrNone);
                } else {
                    upsertResults = Database.upsert(typedRecords, allOrNone);
                }
            } else if (operation == 'delete') {
                deleteResults = Database.delete(typedRecords, allOrNone);
            }

            System.debug(LoggingLevel.INFO, 'ORGCOCKPIT_SIM_END:' + txId);
            dmlDurationMs = System.currentTimeMillis() - startedAt;
            afterDmlLim = captureLimits();

            Set<Id> succeededIds = collectSucceededIds(operation, saveResults, upsertResults, deleteResults);
            if (!succeededIds.isEmpty() && operation != 'delete') {
                afterById = queryRecordsByIds(canonicalObjectName, queryFieldNames, succeededIds);
            }

            // Re-query Master-Detail parent rollup fields inside transaction
            for (ParentSnapshot ps : parentSnapshots) {
                if (!ps.beforeById.isEmpty()) {
                    List<String> pFields = new List<String>{ 'Id' };
                    if (String.isNotBlank(ps.displayField) && ps.displayField != 'Id') {
                        pFields.add(ps.displayField);
                    }
                    pFields.addAll(ps.calcFieldNames);
                    Set<Id> pIds = ps.beforeById.keySet();
                    String pSoql = 'SELECT ' + String.join(pFields, ', ') +
                        ' FROM ' + ps.parentObjectName +
                        ' WHERE Id IN :pIds';
                    ps.afterById = new Map<Id, SObject>(Database.query(pSoql));
                }
            }
        } catch (Exception ex) {
            if (afterDmlLim == null) {
                afterDmlLim = captureLimits();
            }
            unhandledException = ex.getTypeName() + ': ' + ex.getMessage();
            unhandledStackTrace = ex.getStackTraceString();
        } finally {
            Database.rollback(sp);
        }

        if (beforeLim == null) {
            beforeLim = captureLimits();
        }
        if (afterDmlLim == null) {
            afterDmlLim = beforeLim;
        }

        // Build per-row simulation output and diffs
        List<Map<String, Object>> rowResults = new List<Map<String, Object>>();
        Integer succeededCount = 0;
        Integer failedCount = 0;
        Integer changedRecordCount = 0;
        Integer totalFieldChanges = 0;
        Integer automationChanges = 0;
        Integer formulaChanges = 0;

        for (Integer i = 0; i < typedRecords.size(); i++) {
            SObject inputRec = typedRecords[i];
            Set<String> inputFieldsLower = inputFieldNamesLowerByRow[i];
            Map<String, Object> inputValsLower = inputValuesLowerByRow[i];

            Boolean isSuccess = false;
            String recIdStr = inputRec.Id != null ? String.valueOf(inputRec.Id) : '';
            String actionLabel = operation;
            List<Map<String, Object>> rowErrors = new List<Map<String, Object>>();

            if (operation == 'insert' || operation == 'update') {
                Database.SaveResult sr = (saveResults != null && i < saveResults.size()) ? saveResults[i] : null;
                if (sr != null) {
                    isSuccess = sr.isSuccess();
                    if (sr.getId() != null) {
                        recIdStr = String.valueOf(sr.getId());
                    }
                    actionLabel = operation == 'insert' ? 'Created' : 'Updated';
                    rowErrors = convertErrors(sr.getErrors());
                }
            } else if (operation == 'upsert') {
                Database.UpsertResult ur = (upsertResults != null && i < upsertResults.size()) ? upsertResults[i] : null;
                if (ur != null) {
                    isSuccess = ur.isSuccess();
                    if (ur.getId() != null) {
                        recIdStr = String.valueOf(ur.getId());
                    }
                    actionLabel = ur.isCreated() ? 'Created' : 'Updated';
                    rowErrors = convertErrors(ur.getErrors());
                }
            } else if (operation == 'delete') {
                Database.DeleteResult dr = (deleteResults != null && i < deleteResults.size()) ? deleteResults[i] : null;
                if (dr != null) {
                    isSuccess = dr.isSuccess();
                    if (dr.getId() != null) {
                        recIdStr = String.valueOf(dr.getId());
                    }
                    actionLabel = 'Deleted';
                    rowErrors = convertErrors(dr.getErrors());
                }
            }

            if (!isSuccess && rowErrors.isEmpty() && String.isNotBlank(unhandledException)) {
                rowErrors.add(new Map<String, Object>{
                    'statusCode' => 'UNHANDLED_EXCEPTION',
                    'message' => unhandledException,
                    'fields' => new List<String>()
                });
            }

            if (isSuccess) {
                succeededCount++;
            } else {
                failedCount++;
            }

            SObject beforeRec = null;
            if (String.isNotBlank(recIdStr) && beforeById.containsKey((Id) recIdStr)) {
                beforeRec = beforeById.get((Id) recIdStr);
            } else if (operation == 'upsert' && String.isNotBlank(canonicalExtIdField)) {
                Object ev = inputRec.get(canonicalExtIdField);
                if (ev != null && beforeByExtVal.containsKey(String.valueOf(ev))) {
                    beforeRec = beforeByExtVal.get(String.valueOf(ev));
                }
            }

            SObject afterRec = null;
            if (isSuccess && operation != 'delete' && String.isNotBlank(recIdStr) && afterById.containsKey((Id) recIdStr)) {
                afterRec = afterById.get((Id) recIdStr);
            }

            List<Map<String, Object>> rowDiffs = new List<Map<String, Object>>();
            if (isSuccess) {
                rowDiffs = computeRowDiffs(
                    operation,
                    actionLabel,
                    queryFieldNames,
                    fieldMetaByLower,
                    beforeRec,
                    afterRec,
                    inputFieldsLower,
                    inputValsLower
                );
            }

            Integer rowChangeCount = 0;
            Integer rowAutomationCount = 0;
            Integer rowFormulaCount = 0;
            for (Map<String, Object> d : rowDiffs) {
                if (d.get('changed') == true) {
                    rowChangeCount++;
                    String src = String.valueOf(d.get('changeSource'));
                    if (src == 'FORMULA_ROLLUP') {
                        rowFormulaCount++;
                    } else if (src == 'TRIGGER_FLOW' || src == 'AUTOMATION_OVERRIDE') {
                        rowAutomationCount++;
                    }
                }
            }
            if (rowChangeCount > 0) {
                changedRecordCount++;
            }
            totalFieldChanges += rowChangeCount;
            automationChanges += rowAutomationCount;
            formulaChanges += rowFormulaCount;

            rowResults.add(new Map<String, Object>{
                'rowNumber' => rowNumbers[i],
                'recordId' => recIdStr,
                'success' => isSuccess,
                'action' => isSuccess ? actionLabel : 'Failed',
                'errors' => rowErrors,
                'changeCount' => rowChangeCount,
                'automationChangeCount' => rowAutomationCount,
                'formulaChangeCount' => rowFormulaCount,
                'diffs' => rowDiffs
            });
        }

        // Compute parent rollup diffs
        List<Map<String, Object>> parentRollupDiffs = computeParentRollupDiffs(parentSnapshots);

        // Compute governor limit deltas
        Map<String, Object> limitsMap = buildLimitsPayload(beforeLim, afterDmlLim);

        // Build non-transactional side effect warnings
        List<Map<String, Object>> sideEffectWarnings = buildSideEffectWarnings(limitsMap);

        Map<String, Object> responsePayload = new Map<String, Object>{
            'rolledBack' => true,
            'txId' => txId,
            'operation' => operation,
            'objectApiName' => canonicalObjectName,
            'allOrNone' => allOrNone,
            'durationMs' => dmlDurationMs,
            'unhandledException' => unhandledException,
            'unhandledStackTrace' => unhandledStackTrace,
            'summary' => new Map<String, Object>{
                'total' => typedRecords.size(),
                'succeeded' => succeededCount,
                'failed' => failedCount,
                'changedRecordCount' => changedRecordCount,
                'totalFieldChanges' => totalFieldChanges,
                'automationChanges' => automationChanges,
                'formulaChanges' => formulaChanges
            },
            'limits' => limitsMap,
            'sideEffectWarnings' => sideEffectWarnings,
            'rows' => rowResults,
            'parentRollupDiffs' => parentRollupDiffs
        };

        return JSON.serialize(responsePayload);
    }

    private static List<String> selectQueryFields(
        List<FieldMeta> accessibleFields,
        Set<String> submittedLower,
        String objectApiName
    ) {
        List<String> priority = new List<String>();
        List<String> secondary = new List<String>();
        Set<String> seen = new Set<String>();

        for (FieldMeta fm : accessibleFields) {
            String low = fm.apiName.toLowerCase();
            if (seen.contains(low)) {
                continue;
            }
            seen.add(low);
            if (low == 'id' || low == 'name' || submittedLower.contains(low) || fm.isCalculated || fm.isCustom) {
                priority.add(fm.apiName);
            } else {
                secondary.add(fm.apiName);
            }
        }

        List<String> chosen = new List<String>();
        Integer approxLen = 50 + objectApiName.length();
        for (String f : priority) {
            if (approxLen + f.length() + 2 > MAX_SOQL_LEN) {
                break;
            }
            chosen.add(f);
            approxLen += f.length() + 2;
        }
        for (String f : secondary) {
            if (approxLen + f.length() + 2 > MAX_SOQL_LEN) {
                break;
            }
            chosen.add(f);
            approxLen += f.length() + 2;
        }
        if (chosen.isEmpty()) {
            chosen.add('Id');
        }
        return chosen;
    }

    private static Map<Id, SObject> queryRecordsByIds(String objectApiName, List<String> fields, Set<Id> ids) {
        if (ids == null || ids.isEmpty()) {
            return new Map<Id, SObject>();
        }
        String soql = 'SELECT ' + String.join(fields, ', ') + ' FROM ' + objectApiName + ' WHERE Id IN :ids';
        return new Map<Id, SObject>(Database.query(soql));
    }

    private static List<ParentSnapshot> captureParentBeforeSnapshots(
        Schema.DescribeSObjectResult childDsr,
        List<SObject> typedRecords,
        Map<Id, SObject> beforeById
    ) {
        List<ParentSnapshot> snapshots = new List<ParentSnapshot>();
        for (Schema.SObjectField sof : childDsr.fields.getMap().values()) {
            if (snapshots.size() >= MAX_PARENT_OBJECTS) {
                break;
            }
            Schema.DescribeFieldResult dfr = sof.getDescribe();
            if (dfr.getRelationshipOrder() == null || !dfr.isAccessible() || dfr.getReferenceTo().isEmpty()) {
                continue;
            }
            String relField = dfr.getName();
            Set<Id> parentIds = new Set<Id>();
            for (SObject rec : typedRecords) {
                Object pv = rec.get(relField);
                if (pv != null) {
                    try {
                        parentIds.add((Id) String.valueOf(pv));
                    } catch (Exception ignored) {
                        // Ignore invalid ID format; DML will report it
                    }
                }
            }
            for (SObject brec : beforeById.values()) {
                Object pv = brec.get(relField);
                if (pv != null) {
                    parentIds.add((Id) pv);
                }
            }
            if (parentIds.isEmpty()) {
                continue;
            }

            Schema.DescribeSObjectResult parentDsr = dfr.getReferenceTo()[0].getDescribe();
            if (!parentDsr.isAccessible()) {
                continue;
            }
            List<String> calcFields = new List<String>();
            String displayField = 'Id';
            for (Schema.SObjectField psof : parentDsr.fields.getMap().values()) {
                Schema.DescribeFieldResult pdfr = psof.getDescribe();
                if (!pdfr.isAccessible()) {
                    continue;
                }
                if (pdfr.isNameField()) {
                    displayField = pdfr.getName();
                }
                if (pdfr.isCalculated()) {
                    calcFields.add(pdfr.getName());
                }
            }
            if (calcFields.isEmpty()) {
                continue;
            }

            List<String> pSelect = new List<String>{ 'Id' };
            if (displayField != 'Id') {
                pSelect.add(displayField);
            }
            for (String cf : calcFields) {
                if (pSelect.size() >= 60) {
                    break;
                }
                pSelect.add(cf);
            }
            String soql = 'SELECT ' + String.join(pSelect, ', ') +
                ' FROM ' + parentDsr.getName() +
                ' WHERE Id IN :parentIds';
            Map<Id, SObject> pBefore = new Map<Id, SObject>(Database.query(soql));

            ParentSnapshot ps = new ParentSnapshot();
            ps.parentObjectName = parentDsr.getName();
            ps.relationshipField = relField;
            ps.calcFieldNames = new List<String>();
            for (String cf : calcFields) {
                if (ps.calcFieldNames.size() < 58) {
                    ps.calcFieldNames.add(cf);
                }
            }
            ps.displayField = displayField;
            ps.beforeById = pBefore;
            ps.afterById = new Map<Id, SObject>();
            snapshots.add(ps);
        }
        return snapshots;
    }

    private static List<Map<String, Object>> computeParentRollupDiffs(List<ParentSnapshot> parentSnapshots) {
        List<Map<String, Object>> out = new List<Map<String, Object>>();
        for (ParentSnapshot ps : parentSnapshots) {
            Schema.SObjectType pType = Schema.getGlobalDescribe().get(ps.parentObjectName);
            Map<String, Schema.SObjectField> pFieldMap = pType != null ? pType.getDescribe().fields.getMap() : new Map<String, Schema.SObjectField>();
            for (Id pId : ps.beforeById.keySet()) {
                SObject bRec = ps.beforeById.get(pId);
                SObject aRec = ps.afterById.get(pId);
                if (bRec == null || aRec == null) {
                    continue;
                }
                String parentLabel = ps.displayField != 'Id' && aRec.get(ps.displayField) != null
                    ? String.valueOf(aRec.get(ps.displayField))
                    : String.valueOf(pId);
                for (String cf : ps.calcFieldNames) {
                    Object bVal = bRec.get(cf);
                    Object aVal = aRec.get(cf);
                    if (!valuesEqual(bVal, aVal)) {
                        String fieldLabel = pFieldMap.containsKey(cf) ? pFieldMap.get(cf).getDescribe().getLabel() : cf;
                        out.add(new Map<String, Object>{
                            'parentObject' => ps.parentObjectName,
                            'parentId' => String.valueOf(pId),
                            'parentName' => parentLabel,
                            'relationshipField' => ps.relationshipField,
                            'fieldApiName' => cf,
                            'fieldLabel' => fieldLabel,
                            'beforeValue' => formatValue(bVal),
                            'afterValue' => formatValue(aVal)
                        });
                    }
                }
            }
        }
        return out;
    }

    private static Set<Id> collectSucceededIds(
        String operation,
        List<Database.SaveResult> saveResults,
        List<Database.UpsertResult> upsertResults,
        List<Database.DeleteResult> deleteResults
    ) {
        Set<Id> ids = new Set<Id>();
        if (operation == 'insert' || operation == 'update') {
            if (saveResults != null) {
                for (Database.SaveResult sr : saveResults) {
                    if (sr != null && sr.isSuccess() && sr.getId() != null) {
                        ids.add(sr.getId());
                    }
                }
            }
        } else if (operation == 'upsert') {
            if (upsertResults != null) {
                for (Database.UpsertResult ur : upsertResults) {
                    if (ur != null && ur.isSuccess() && ur.getId() != null) {
                        ids.add(ur.getId());
                    }
                }
            }
        } else if (operation == 'delete') {
            if (deleteResults != null) {
                for (Database.DeleteResult dr : deleteResults) {
                    if (dr != null && dr.isSuccess() && dr.getId() != null) {
                        ids.add(dr.getId());
                    }
                }
            }
        }
        return ids;
    }

    private static List<Map<String, Object>> convertErrors(List<Database.Error> errs) {
        List<Map<String, Object>> out = new List<Map<String, Object>>();
        if (errs == null) {
            return out;
        }
        for (Database.Error e : errs) {
            out.add(new Map<String, Object>{
                'statusCode' => String.valueOf(e.getStatusCode()),
                'message' => e.getMessage(),
                'fields' => e.getFields() == null ? new List<String>() : new List<String>(e.getFields())
            });
        }
        return out;
    }

    private static List<Map<String, Object>> computeRowDiffs(
        String operation,
        String actionLabel,
        List<String> queryFieldNames,
        Map<String, FieldMeta> fieldMetaByLower,
        SObject beforeRec,
        SObject afterRec,
        Set<String> inputFieldsLower,
        Map<String, Object> inputValsLower
    ) {
        List<Map<String, Object>> diffs = new List<Map<String, Object>>();
        Boolean isInsertLike = operation == 'insert' || actionLabel == 'Created';

        for (String apiName : queryFieldNames) {
            String low = apiName.toLowerCase();
            FieldMeta fm = fieldMetaByLower.get(low);
            Object bVal = beforeRec != null ? beforeRec.get(apiName) : null;
            Object aVal = afterRec != null ? afterRec.get(apiName) : null;

            Boolean isSubmitted = inputFieldsLower.contains(low);
            Boolean changed = !valuesEqual(bVal, aVal);

            if (operation == 'delete') {
                if (bVal == null) {
                    continue;
                }
                changed = true;
            } else if (isInsertLike) {
                if (aVal == null && !isSubmitted) {
                    continue;
                }
            } else {
                // For update, keep changed fields + explicitly submitted fields (even if unchanged)
                if (!changed && !isSubmitted) {
                    continue;
                }
            }

            String changeSource = 'USER_INPUT';
            if (operation == 'delete') {
                changeSource = 'USER_INPUT';
            } else if (fm != null && fm.isCalculated) {
                changeSource = 'FORMULA_ROLLUP';
            } else if (isSubmitted) {
                Object submittedVal = inputValsLower.get(low);
                changeSource = valuesEqual(submittedVal, aVal) ? 'USER_INPUT' : 'AUTOMATION_OVERRIDE';
            } else if (isInsertLike && SYSTEM_DEFAULT_FIELDS.contains(low)) {
                changeSource = 'DEFAULT_VALUE';
            } else {
                changeSource = 'TRIGGER_FLOW';
            }

            diffs.add(new Map<String, Object>{
                'apiName' => apiName,
                'label' => fm != null ? fm.label : apiName,
                'type' => fm != null ? fm.typeName : 'string',
                'isCustom' => fm != null ? fm.isCustom : false,
                'isCalculated' => fm != null ? fm.isCalculated : false,
                'beforeValue' => formatValue(bVal),
                'afterValue' => formatValue(aVal),
                'submittedValue' => isSubmitted ? formatValue(inputValsLower.get(low)) : null,
                'changed' => changed,
                'changeSource' => changeSource
            });
        }
        return diffs;
    }

    private static Boolean valuesEqual(Object a, Object b) {
        if (a == null && b == null) {
            return true;
        }
        if (a == null || b == null) {
            return String.valueOf(a == null ? b : a) == '';
        }
        if (a instanceof Decimal || a instanceof Double || a instanceof Integer || a instanceof Long ||
            b instanceof Decimal || b instanceof Double || b instanceof Integer || b instanceof Long) {
            try {
                Decimal da = Decimal.valueOf(String.valueOf(a));
                Decimal db = Decimal.valueOf(String.valueOf(b));
                return da.compareTo(db) == 0;
            } catch (Exception ignored) {
                // Fall back to string comparison
            }
        }
        if (a instanceof Boolean || b instanceof Boolean) {
            return String.valueOf(a).toLowerCase() == String.valueOf(b).toLowerCase();
        }
        return String.valueOf(a) == String.valueOf(b);
    }

    private static String formatValue(Object val) {
        if (val == null) {
            return null;
        }
        if (val instanceof Datetime) {
            return ((Datetime) val).formatGmt('yyyy-MM-dd\'T\'HH:mm:ss.SSS\'Z\'');
        }
        if (val instanceof Date) {
            return String.valueOf((Date) val);
        }
        return String.valueOf(val);
    }

    private static LimitSnapshot captureLimits() {
        LimitSnapshot snap = new LimitSnapshot();
        snap.queries = Limits.getQueries();
        snap.queryRows = Limits.getQueryRows();
        snap.dmlStatements = Limits.getDmlStatements();
        snap.dmlRows = Limits.getDmlRows();
        snap.cpuTimeMs = Limits.getCpuTime();
        snap.heapSizeBytes = Limits.getHeapSize();
        snap.callouts = Limits.getCallouts();
        snap.publishImmediateDml = Limits.getPublishImmediateDML();
        snap.futureCalls = Limits.getFutureCalls();
        snap.queueableJobs = Limits.getQueueableJobs();
        snap.emailInvocations = Limits.getEmailInvocations();
        return snap;
    }

    private static Map<String, Object> limitEntry(Integer used, Integer maxVal) {
        Integer safeUsed = Math.max(0, used);
        Integer safeMax = Math.max(1, maxVal);
        Decimal pct = (Decimal.valueOf(safeUsed) * 100) / Decimal.valueOf(safeMax);
        return new Map<String, Object>{
            'used' => safeUsed,
            'max' => safeMax,
            'pct' => pct.setScale(1)
        };
    }

    private static Map<String, Object> buildLimitsPayload(LimitSnapshot beforeLim, LimitSnapshot afterLim) {
        return new Map<String, Object>{
            'queries' => limitEntry(afterLim.queries - beforeLim.queries, Limits.getLimitQueries()),
            'queryRows' => limitEntry(afterLim.queryRows - beforeLim.queryRows, Limits.getLimitQueryRows()),
            'dmlStatements' => limitEntry(afterLim.dmlStatements - beforeLim.dmlStatements, Limits.getLimitDmlStatements()),
            'dmlRows' => limitEntry(afterLim.dmlRows - beforeLim.dmlRows, Limits.getLimitDmlRows()),
            'cpuTimeMs' => limitEntry(afterLim.cpuTimeMs - beforeLim.cpuTimeMs, Limits.getLimitCpuTime()),
            'heapSizeBytes' => limitEntry(afterLim.heapSizeBytes - beforeLim.heapSizeBytes, Limits.getLimitHeapSize()),
            'callouts' => limitEntry(afterLim.callouts - beforeLim.callouts, Limits.getLimitCallouts()),
            'publishImmediateDml' => limitEntry(
                afterLim.publishImmediateDml - beforeLim.publishImmediateDml,
                Limits.getLimitPublishImmediateDML()
            ),
            'futureCalls' => limitEntry(afterLim.futureCalls - beforeLim.futureCalls, Limits.getLimitFutureCalls()),
            'queueableJobs' => limitEntry(afterLim.queueableJobs - beforeLim.queueableJobs, Limits.getLimitQueueableJobs()),
            'emailInvocations' => limitEntry(
                afterLim.emailInvocations - beforeLim.emailInvocations,
                Limits.getLimitEmailInvocations()
            )
        };
    }

    private static List<Map<String, Object>> buildSideEffectWarnings(Map<String, Object> limitsMap) {
        List<Map<String, Object>> warnings = new List<Map<String, Object>>();
        Integer pubImm = Integer.valueOf(((Map<String, Object>) limitsMap.get('publishImmediateDml')).get('used'));
        Integer callouts = Integer.valueOf(((Map<String, Object>) limitsMap.get('callouts')).get('used'));

        if (pubImm > 0) {
            warnings.add(new Map<String, Object>{
                'severity' => 'critical',
                'message' => pubImm + ' Publish-Immediately Platform Event DML operation(s) detected during simulation. Salesforce does NOT roll back Publish-Immediately events on Savepoint rollback.'
            });
        }
        if (callouts > 0) {
            warnings.add(new Map<String, Object>{
                'severity' => 'critical',
                'message' => callouts + ' external callout(s) occurred during simulation and cannot be rolled back.'
            });
        }
        warnings.add(new Map<String, Object>{
            'severity' => 'advisory',
            'message' => 'All database record mutations were rolled back via Savepoint. Note: non-transactional side effects (Publish-Immediately Platform Events, external HTTP callouts, and Auto-Number sequence increments) cannot be rolled back by Salesforce.'
        });
        return warnings;
    }
}
