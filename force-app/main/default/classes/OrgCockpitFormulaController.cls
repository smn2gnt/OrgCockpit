public with sharing class OrgCockpitFormulaController {
    @TestVisible
    private static Boolean bypassPermissionCheckForTest = false;

    private static final Integer MAX_FORMULA_CHARS = 3900;
    private static final Integer MAX_BATCH_RECORDS = 200;

    private static final List<FormulaEval.FormulaReturnType> AUTO_DETECT_ORDER = new List<FormulaEval.FormulaReturnType>{
        FormulaEval.FormulaReturnType.BOOLEAN,
        FormulaEval.FormulaReturnType.DATE,
        FormulaEval.FormulaReturnType.DATETIME,
        FormulaEval.FormulaReturnType.TIME,
        FormulaEval.FormulaReturnType.DECIMAL,
        FormulaEval.FormulaReturnType.STRING,
        FormulaEval.FormulaReturnType.ID
    };

    private static final Map<String, FormulaEval.FormulaReturnType> RETURN_TYPE_MAP = new Map<String, FormulaEval.FormulaReturnType>{
        'BOOLEAN' => FormulaEval.FormulaReturnType.BOOLEAN,
        'DATE' => FormulaEval.FormulaReturnType.DATE,
        'DATETIME' => FormulaEval.FormulaReturnType.DATETIME,
        'DECIMAL' => FormulaEval.FormulaReturnType.DECIMAL,
        'DOUBLE' => FormulaEval.FormulaReturnType.DOUBLE,
        'ID' => FormulaEval.FormulaReturnType.ID,
        'INTEGER' => FormulaEval.FormulaReturnType.INTEGER,
        'LONG' => FormulaEval.FormulaReturnType.LONG,
        'STRING' => FormulaEval.FormulaReturnType.STRING,
        'TIME' => FormulaEval.FormulaReturnType.TIME
    };

    private static void enforceAccess() {
        if (Test.isRunningTest() && bypassPermissionCheckForTest) {
            return;
        }
        if (!FeatureManagement.checkPermission('OrgCockpit_Access')) {
            throw new AuraHandledException('Access denied: OrgCockpit_Access custom permission is required.');
        }
    }

    @AuraEnabled
    public static String evaluateFormula(String requestJson) {
        enforceAccess();
        if (String.isBlank(requestJson)) {
            throw new AuraHandledException('Formula evaluation request payload cannot be blank.');
        }

        Map<String, Object> req;
        try {
            req = (Map<String, Object>) JSON.deserializeUntyped(requestJson);
        } catch (Exception ex) {
            throw new AuraHandledException('Invalid formula request JSON: ' + ex.getMessage());
        }

        String requestedObj = req.get('objectApiName') == null ? '' : String.valueOf(req.get('objectApiName')).trim();
        if (String.isBlank(requestedObj)) {
            throw new AuraHandledException('objectApiName is required.');
        }

        Schema.SObjectType sObjType = Schema.getGlobalDescribe().get(requestedObj);
        if (sObjType == null) {
            throw new AuraHandledException('Unknown SObject type: ' + requestedObj);
        }
        Schema.DescribeSObjectResult dsr = sObjType.getDescribe();
        if (!dsr.isAccessible()) {
            throw new AuraHandledException('Insufficient read access on ' + dsr.getName() + '.');
        }
        String canonicalObjectName = dsr.getName();

        String formulaText = req.get('formula') == null ? '' : String.valueOf(req.get('formula')).trim();
        if (String.isBlank(formulaText)) {
            throw new AuraHandledException('Formula expression cannot be blank.');
        }
        if (formulaText.length() > MAX_FORMULA_CHARS) {
            return JSON.serialize(new Map<String, Object>{
                'valid' => false,
                'compileError' => 'Formula exceeds Salesforce limit of ' + MAX_FORMULA_CHARS + ' characters (' + formulaText.length() + ').',
                'durationMs' => 0
            });
        }

        String requestedReturnType = req.get('returnType') == null ? 'AUTO' : String.valueOf(req.get('returnType')).trim().toUpperCase();
        Boolean parseAsTemplate = req.get('parseAsTemplate') == true;
        Boolean treatNumericNullAsZero = req.get('treatNumericNullAsZero') == null ? true : (req.get('treatNumericNullAsZero') == true);
        String mode = req.get('mode') == null ? 'soql' : String.valueOf(req.get('mode')).trim();

        Long startedMs = System.currentTimeMillis();
        Integer queriesBefore = Limits.getQueries();
        Integer cpuBefore = Limits.getCpuTime();

        // Compile formula
        FormulaEval.FormulaInstance formulaInst = null;
        String resolvedReturnType = '';
        Boolean autoDetected = false;
        String compileError = '';

        if (parseAsTemplate) {
            resolvedReturnType = 'STRING';
            try {
                formulaInst = buildInstance(sObjType, formulaText, FormulaEval.FormulaReturnType.STRING, true, treatNumericNullAsZero);
            } catch (Exception ex) {
                compileError = ex.getMessage();
            }
        } else if (requestedReturnType == 'AUTO' || String.isBlank(requestedReturnType)) {
            autoDetected = true;
            for (FormulaEval.FormulaReturnType candidate : AUTO_DETECT_ORDER) {
                try {
                    formulaInst = buildInstance(sObjType, formulaText, candidate, false, treatNumericNullAsZero);
                    resolvedReturnType = String.valueOf(candidate);
                    compileError = '';
                    break;
                } catch (Exception ex) {
                    compileError = ex.getMessage();
                    if (!isReturnTypeMismatchError(compileError)) {
                        break;
                    }
                }
            }
        } else {
            FormulaEval.FormulaReturnType explicitRt = RETURN_TYPE_MAP.get(requestedReturnType);
            if (explicitRt == null) {
                throw new AuraHandledException('Unsupported FormulaReturnType: ' + requestedReturnType);
            }
            resolvedReturnType = requestedReturnType;
            try {
                formulaInst = buildInstance(sObjType, formulaText, explicitRt, false, treatNumericNullAsZero);
            } catch (Exception ex) {
                compileError = ex.getMessage();
            }
        }

        if (formulaInst == null) {
            return JSON.serialize(new Map<String, Object>{
                'valid' => false,
                'objectApiName' => canonicalObjectName,
                'returnType' => resolvedReturnType,
                'autoDetected' => autoDetected,
                'compileError' => String.isNotBlank(compileError)
                    ? sanitizeFormulaError(compileError)
                    : 'Formula compilation failed.',
                'durationMs' => System.currentTimeMillis() - startedMs
            });
        }

        // Extract referenced fields and enrich with describe metadata
        List<String> referencedFields = new List<String>();
        Set<String> rawRefSet = formulaInst.getReferencedFields();
        if (rawRefSet != null) {
            referencedFields.addAll(rawRefSet);
            referencedFields.sort();
        }

        Map<String, Schema.SObjectField> fieldsMap = dsr.fields.getMap();
        List<Map<String, Object>> referencedFieldMeta = buildReferencedFieldMeta(referencedFields, fieldsMap);

        if (mode == 'validateOnly') {
            return JSON.serialize(new Map<String, Object>{
                'valid' => true,
                'objectApiName' => canonicalObjectName,
                'returnType' => resolvedReturnType,
                'autoDetected' => autoDetected,
                'referencedFields' => referencedFields,
                'referencedFieldMeta' => referencedFieldMeta,
                'queryExecuted' => '',
                'rows' => new List<Map<String, Object>>(),
                'summary' => new Map<String, Object>{
                    'evaluatedCount' => 0,
                    'nullCount' => 0,
                    'errorCount' => 0,
                    'durationMs' => System.currentTimeMillis() - startedMs,
                    'cpuTimeMs' => Limits.getCpuTime() - cpuBefore,
                    'queriesUsed' => Limits.getQueries() - queriesBefore
                }
            });
        }

        // Build selective SELECT list (expanding transitive formula dependencies)
        String displayField = findDisplayField(fieldsMap);
        List<String> selectFields = expandSelectFieldsForFormulas(sObjType, fieldsMap, displayField, referencedFields);
        String selectClause = 'SELECT ' + String.join(selectFields, ', ') + ' FROM ' + canonicalObjectName;

        List<SObject> queriedRecords = new List<SObject>();
        String queryExecuted = '';
        Map<String, Object> fieldOverrides = req.get('fieldOverrides') instanceof Map<String, Object>
            ? (Map<String, Object>) req.get('fieldOverrides')
            : null;

        if (mode == 'record') {
            String recIdStr = req.get('recordId') == null ? '' : String.valueOf(req.get('recordId')).trim();
            if (String.isBlank(recIdStr)) {
                throw new AuraHandledException('recordId is required in single-record evaluation mode.');
            }
            Id targetId;
            try {
                targetId = (Id) recIdStr;
            } catch (Exception ex) {
                throw new AuraHandledException('Invalid recordId: ' + recIdStr);
            }
            queryExecuted = selectClause + ' WHERE Id = :targetId LIMIT 1';
            queriedRecords = Database.query(queryExecuted, AccessLevel.USER_MODE);
            if (queriedRecords.isEmpty()) {
                throw new AuraHandledException('Record ' + recIdStr + ' was not found or is not accessible.');
            }
            if (fieldOverrides != null && !fieldOverrides.isEmpty()) {
                applyFieldOverrides(queriedRecords[0], fieldOverrides, fieldsMap);
            }
        } else if (mode == 'recordIds') {
            List<Id> orderedIds = new List<Id>();
            Set<Id> uniqueIds = new Set<Id>();
            Object rawIdsObj = req.get('recordIds');
            if (rawIdsObj instanceof List<Object>) {
                for (Object idObj : (List<Object>) rawIdsObj) {
                    if (orderedIds.size() >= MAX_BATCH_RECORDS) {
                        break;
                    }
                    if (idObj == null) {
                        continue;
                    }
                    try {
                        Id parsedId = (Id) String.valueOf(idObj).trim();
                        if (!uniqueIds.contains(parsedId)) {
                            uniqueIds.add(parsedId);
                            orderedIds.add(parsedId);
                        }
                    } catch (Exception ignored) {
                        // Skip malformed IDs
                    }
                }
            }
            if (orderedIds.isEmpty()) {
                throw new AuraHandledException('At least one valid Record ID is required in recordIds mode.');
            }
            queryExecuted = selectClause + ' WHERE Id IN :uniqueIds LIMIT ' + MAX_BATCH_RECORDS;
            Map<Id, SObject> byId = new Map<Id, SObject>(Database.query(queryExecuted, AccessLevel.USER_MODE));
            for (Id oid : orderedIds) {
                if (byId.containsKey(oid)) {
                    queriedRecords.add(byId.get(oid));
                }
            }
        } else {
            // 'soql' mode
            String whereClause = req.get('whereClause') == null ? '' : String.valueOf(req.get('whereClause')).trim();
            String orderByClause = req.get('orderByClause') == null ? '' : String.valueOf(req.get('orderByClause')).trim();
            Integer limitCount = 25;
            if (req.get('limitCount') != null) {
                try {
                    limitCount = Math.min(MAX_BATCH_RECORDS, Math.max(1, Integer.valueOf(String.valueOf(req.get('limitCount')))));
                } catch (Exception ignored) {
                    limitCount = 25;
                }
            }

            if (whereClause.contains(';') || orderByClause.contains(';')) {
                throw new AuraHandledException('Semicolons are not permitted in WHERE or ORDER BY clauses.');
            }
            if (whereClause.toUpperCase().startsWith('WHERE ')) {
                whereClause = whereClause.substring(6).trim();
            }
            if (orderByClause.toUpperCase().startsWith('ORDER BY ')) {
                orderByClause = orderByClause.substring(9).trim();
            }

            queryExecuted = selectClause;
            if (String.isNotBlank(whereClause)) {
                queryExecuted += ' WHERE ' + whereClause;
            }
            if (String.isNotBlank(orderByClause)) {
                queryExecuted += ' ORDER BY ' + orderByClause;
            } else if (fieldsMap.containsKey('LastModifiedDate')) {
                queryExecuted += ' ORDER BY LastModifiedDate DESC';
            }
            queryExecuted += ' LIMIT ' + limitCount;
            try {
                queriedRecords = Database.query(queryExecuted, AccessLevel.USER_MODE);
            } catch (Exception ex) {
                throw new AuraHandledException('SOQL query failed: ' + ex.getMessage());
            }
        }

        // Evaluate formula across queried records
        List<Map<String, Object>> evalRows = new List<Map<String, Object>>();
        Integer nullCount = 0;
        Integer errorCount = 0;

        for (SObject rec : queriedRecords) {
            Map<String, Object> refValues = new Map<String, Object>();
            for (String rf : referencedFields) {
                refValues.put(rf, formatValue(extractFieldPathValue(rec, rf)));
            }

            Object evalResult = null;
            String evalErr = '';
            try {
                evalResult = formulaInst.evaluate(rec);
                if (evalResult == null) {
                    nullCount++;
                }
            } catch (Exception ex) {
                errorCount++;
                evalErr = sanitizeFormulaError(ex.getMessage());
            }

            String displayName = displayField != 'Id' && rec.get(displayField) != null
                ? String.valueOf(rec.get(displayField))
                : String.valueOf(rec.Id);

            evalRows.add(new Map<String, Object>{
                'recordId' => String.valueOf(rec.Id),
                'displayName' => displayName,
                'referencedValues' => refValues,
                'value' => toJsonSafeValue(evalResult),
                'formattedValue' => evalResult == null ? '' : formatValue(evalResult),
                'isNull' => evalResult == null,
                'error' => evalErr
            });
        }

        return JSON.serialize(new Map<String, Object>{
            'valid' => true,
            'objectApiName' => canonicalObjectName,
            'returnType' => resolvedReturnType,
            'autoDetected' => autoDetected,
            'referencedFields' => referencedFields,
            'referencedFieldMeta' => referencedFieldMeta,
            'queryExecuted' => queryExecuted,
            'rows' => evalRows,
            'summary' => new Map<String, Object>{
                'evaluatedCount' => evalRows.size(),
                'nullCount' => nullCount,
                'errorCount' => errorCount,
                'durationMs' => System.currentTimeMillis() - startedMs,
                'cpuTimeMs' => Limits.getCpuTime() - cpuBefore,
                'queriesUsed' => Limits.getQueries() - queriesBefore
            }
        });
    }

    private static FormulaEval.FormulaInstance buildInstance(
        Schema.SObjectType sObjType,
        String formulaText,
        FormulaEval.FormulaReturnType returnType,
        Boolean parseAsTemplate,
        Boolean treatNumericNullAsZero
    ) {
        FormulaEval.FormulaBuilder builder = Formula.builder()
            .withType(sObjType)
            .withReturnType(returnType)
            .withFormula(formulaText)
            .treatNumericNullAsZero(treatNumericNullAsZero);
        if (parseAsTemplate) {
            builder.parseAsTemplate(true);
        }
        if (formulaText.contains('$')) {
            builder.withGlobalVariables(FormulaEval.FormulaGlobal.values());
        }
        return builder.build();
    }

    @TestVisible
    private static Boolean isReturnTypeMismatchError(String message) {
        if (String.isBlank(message)) {
            return false;
        }
        String low = message.toLowerCase();
        return low.contains('expected') ||
            low.contains('return type') ||
            low.contains('incompatible') ||
            low.contains('received') ||
            low.contains('cannot convert');
    }

    private static List<Map<String, Object>> buildReferencedFieldMeta(
        List<String> referencedFields,
        Map<String, Schema.SObjectField> fieldsMap
    ) {
        List<Map<String, Object>> metaList = new List<Map<String, Object>>();
        for (String rf : referencedFields) {
            Boolean isRel = rf.contains('.');
            String label = rf;
            String typeName = isRel ? 'relationship' : 'unknown';
            if (!isRel && fieldsMap.containsKey(rf)) {
                Schema.DescribeFieldResult dfr = fieldsMap.get(rf).getDescribe();
                label = dfr.getLabel();
                typeName = String.valueOf(dfr.getType()).toLowerCase();
            }
            metaList.add(new Map<String, Object>{
                'apiName' => rf,
                'label' => label,
                'type' => typeName,
                'isRelationship' => isRel
            });
        }
        return metaList;
    }

    @TestVisible
    private static String findDisplayField(Map<String, Schema.SObjectField> fieldsMap) {
        for (Schema.SObjectField sof : fieldsMap.values()) {
            Schema.DescribeFieldResult dfr = sof.getDescribe();
            if (dfr.isNameField() && dfr.isAccessible()) {
                return dfr.getName();
            }
        }
        for (String candidate : new List<String>{ 'Name', 'CaseNumber', 'Subject', 'ContractNumber', 'OrderNumber' }) {
            if (fieldsMap.containsKey(candidate) && fieldsMap.get(candidate).getDescribe().isAccessible()) {
                return fieldsMap.get(candidate).getDescribe().getName();
            }
        }
        return 'Id';
    }

    @TestVisible
    private static List<String> expandSelectFieldsForFormulas(
        Schema.SObjectType rootType,
        Map<String, Schema.SObjectField> rootFieldsMap,
        String displayField,
        List<String> referencedFields
    ) {
        List<String> cols = new List<String>();
        Set<String> seen = new Set<String>();
        addSelectColumn(cols, seen, 'Id');
        addSelectColumn(cols, seen, displayField);
        for (String rf : referencedFields) {
            addSelectColumn(cols, seen, rf);
        }

        Map<Schema.SObjectType, Map<String, Schema.SObjectField>> fieldsCache = new Map<Schema.SObjectType, Map<String, Schema.SObjectField>>();
        Map<Schema.SObjectType, Map<String, Schema.DescribeFieldResult>> relCache = new Map<Schema.SObjectType, Map<String, Schema.DescribeFieldResult>>();
        fieldsCache.put(rootType, rootFieldsMap);

        List<String> queue = new List<String>(referencedFields);
        List<Integer> depths = new List<Integer>();
        for (Integer i = 0; i < queue.size(); i++) {
            depths.add(0);
        }
        Set<String> inspectedPaths = new Set<String>();
        Boolean addedFallbackScalars = false;

        Integer cursor = 0;
        while (cursor < queue.size() && cols.size() < 120) {
            String fieldPath = queue[cursor];
            Integer depth = depths[cursor];
            cursor++;
            if (String.isBlank(fieldPath) || depth >= 5) {
                continue;
            }
            String lowPath = fieldPath.toLowerCase();
            if (inspectedPaths.contains(lowPath)) {
                continue;
            }
            inspectedPaths.add(lowPath);

            List<String> parts = fieldPath.split('\\.');
            Schema.SObjectType currType = rootType;
            String prefix = '';
            Boolean validPath = true;

            for (Integer i = 0; i < parts.size() - 1; i++) {
                String relSeg = parts[i];
                Map<String, Schema.DescribeFieldResult> rMap = getRelationshipMap(currType, fieldsCache, relCache);
                Schema.DescribeFieldResult relDfr = rMap.get(relSeg.toLowerCase());
                if (relDfr == null || relDfr.getReferenceTo().isEmpty()) {
                    validPath = false;
                    break;
                }
                if (relDfr.getReferenceTo().size() > 1) {
                    // Polymorphic lookup (e.g. Owner/WhatId) - skip sub-formula expansion
                    validPath = false;
                    break;
                }
                currType = relDfr.getReferenceTo()[0];
                prefix = String.isBlank(prefix) ? relDfr.getRelationshipName() : (prefix + '.' + relDfr.getRelationshipName());
            }

            if (!validPath || currType == null) {
                continue;
            }

            Map<String, Schema.SObjectField> targetFields = getFieldsMap(currType, fieldsCache);
            String leafName = parts[parts.size() - 1];
            Schema.SObjectField leafToken = targetFields.get(leafName);
            if (leafToken == null) {
                continue;
            }
            Schema.DescribeFieldResult leafDfr = leafToken.getDescribe();
            if (!leafDfr.isCalculated() || String.isBlank(leafDfr.getCalculatedFormula())) {
                continue;
            }

            try {
                FormulaEval.FormulaReturnType subRt = mapDisplayTypeToFormulaReturnType(leafDfr.getType());
                FormulaEval.FormulaInstance subInst = buildInstance(
                    currType,
                    leafDfr.getCalculatedFormula(),
                    subRt,
                    false,
                    true
                );
                Set<String> subRefs = subInst.getReferencedFields();
                if (subRefs != null) {
                    for (String sr : subRefs) {
                        String fullSubPath = String.isBlank(prefix) ? sr : (prefix + '.' + sr);
                        if (cols.size() >= 120) {
                            break;
                        }
                        addSelectColumn(cols, seen, fullSubPath);
                        if (!inspectedPaths.contains(fullSubPath.toLowerCase())) {
                            queue.add(fullSubPath);
                            depths.add(depth + 1);
                        }
                    }
                }
            } catch (Exception ignored) {
                if (String.isBlank(prefix) && !addedFallbackScalars) {
                    addedFallbackScalars = true;
                    appendAccessibleScalarFields(rootFieldsMap, cols, seen, 120);
                }
            }
        }
        return cols;
    }

    @TestVisible
    private static void addSelectColumn(List<String> cols, Set<String> seen, String fieldPath) {
        if (String.isBlank(fieldPath)) {
            return;
        }
        String low = fieldPath.toLowerCase();
        if (!seen.contains(low)) {
            seen.add(low);
            cols.add(fieldPath);
        }
    }

    private static Map<String, Schema.SObjectField> getFieldsMap(
        Schema.SObjectType sType,
        Map<Schema.SObjectType, Map<String, Schema.SObjectField>> fieldsCache
    ) {
        if (!fieldsCache.containsKey(sType)) {
            fieldsCache.put(sType, sType.getDescribe().fields.getMap());
        }
        return fieldsCache.get(sType);
    }

    private static Map<String, Schema.DescribeFieldResult> getRelationshipMap(
        Schema.SObjectType sType,
        Map<Schema.SObjectType, Map<String, Schema.SObjectField>> fieldsCache,
        Map<Schema.SObjectType, Map<String, Schema.DescribeFieldResult>> relCache
    ) {
        if (!relCache.containsKey(sType)) {
            Map<String, Schema.DescribeFieldResult> byRel = new Map<String, Schema.DescribeFieldResult>();
            for (Schema.SObjectField sof : getFieldsMap(sType, fieldsCache).values()) {
                Schema.DescribeFieldResult dfr = sof.getDescribe();
                if (String.isNotBlank(dfr.getRelationshipName())) {
                    byRel.put(dfr.getRelationshipName().toLowerCase(), dfr);
                }
            }
            relCache.put(sType, byRel);
        }
        return relCache.get(sType);
    }

    @TestVisible
    private static void appendAccessibleScalarFields(
        Map<String, Schema.SObjectField> fieldsMap,
        List<String> cols,
        Set<String> seen,
        Integer maxCols
    ) {
        for (Schema.SObjectField sof : fieldsMap.values()) {
            if (cols.size() >= maxCols) {
                break;
            }
            Schema.DescribeFieldResult dfr = sof.getDescribe();
            if (!dfr.isAccessible()) {
                continue;
            }
            Schema.DisplayType dt = dfr.getType();
            if (dt == Schema.DisplayType.BASE64 || dt == Schema.DisplayType.ADDRESS || dt == Schema.DisplayType.LOCATION) {
                continue;
            }
            addSelectColumn(cols, seen, dfr.getName());
        }
    }

    @TestVisible
    private static FormulaEval.FormulaReturnType mapDisplayTypeToFormulaReturnType(Schema.DisplayType dt) {
        if (dt == Schema.DisplayType.BOOLEAN) {
            return FormulaEval.FormulaReturnType.BOOLEAN;
        }
        if (dt == Schema.DisplayType.DATE) {
            return FormulaEval.FormulaReturnType.DATE;
        }
        if (dt == Schema.DisplayType.DATETIME) {
            return FormulaEval.FormulaReturnType.DATETIME;
        }
        if (dt == Schema.DisplayType.TIME) {
            return FormulaEval.FormulaReturnType.TIME;
        }
        if (
            dt == Schema.DisplayType.DOUBLE ||
            dt == Schema.DisplayType.CURRENCY ||
            dt == Schema.DisplayType.PERCENT ||
            dt == Schema.DisplayType.INTEGER
        ) {
            return FormulaEval.FormulaReturnType.DECIMAL;
        }
        if (dt == Schema.DisplayType.ID) {
            return FormulaEval.FormulaReturnType.ID;
        }
        return FormulaEval.FormulaReturnType.STRING;
    }

    @TestVisible
    private static String sanitizeFormulaError(String rawMsg) {
        if (String.isBlank(rawMsg)) {
            return '';
        }
        String cleaned = rawMsg.replaceAll('(?is)<a\\b[^>]*>.*?</a>', '');
        cleaned = cleaned.replaceAll('<[^>]+>', ' ');
        cleaned = cleaned.replace('&amp;', '&')
            .replace('&lt;', '<')
            .replace('&gt;', '>')
            .replace('&quot;', '"')
            .replace('&#39;', '\'');
        return cleaned.replaceAll('\\s+', ' ').trim();
    }

    @TestVisible
    private static void applyFieldOverrides(
        SObject rec,
        Map<String, Object> overrides,
        Map<String, Schema.SObjectField> fieldsMap
    ) {
        for (String key : overrides.keySet()) {
            if (!fieldsMap.containsKey(key)) {
                continue;
            }
            Schema.DescribeFieldResult dfr = fieldsMap.get(key).getDescribe();
            if (!dfr.isAccessible() || dfr.isCalculated()) {
                continue;
            }
            String canonicalField = dfr.getName();
            if (canonicalField == 'Id') {
                continue;
            }
            Object rawVal = overrides.get(key);
            if (rawVal == null || String.valueOf(rawVal) == '') {
                rec.put(canonicalField, null);
                continue;
            }
            Schema.DisplayType dt = dfr.getType();
            String sVal = String.valueOf(rawVal);
            try {
                if (dt == Schema.DisplayType.BOOLEAN) {
                    rec.put(canonicalField, sVal.toLowerCase() == 'true');
                } else if (dt == Schema.DisplayType.INTEGER) {
                    rec.put(canonicalField, Integer.valueOf(sVal));
                } else if (dt == Schema.DisplayType.LONG) {
                    rec.put(canonicalField, Long.valueOf(sVal));
                } else if (dt == Schema.DisplayType.DOUBLE || dt == Schema.DisplayType.CURRENCY || dt == Schema.DisplayType.PERCENT) {
                    rec.put(canonicalField, Decimal.valueOf(sVal));
                } else if (dt == Schema.DisplayType.DATE) {
                    rec.put(canonicalField, Date.valueOf(sVal.left(10)));
                } else if (dt == Schema.DisplayType.DATETIME) {
                    rec.put(canonicalField, (Datetime) JSON.deserialize('"' + sVal + '"', Datetime.class));
                } else if (dt == Schema.DisplayType.ID || dt == Schema.DisplayType.REFERENCE) {
                    rec.put(canonicalField, (Id) sVal);
                } else {
                    rec.put(canonicalField, sVal);
                }
            } catch (Exception ignored) {
                // Keep queried value if override cannot be coerced
            }
        }
    }

    @TestVisible
    private static Object extractFieldPathValue(SObject rec, String path) {
        if (rec == null || String.isBlank(path)) {
            return null;
        }
        if (!path.contains('.')) {
            return rec.get(path);
        }
        List<String> parts = path.split('\\.');
        SObject curr = rec;
        for (Integer i = 0; i < parts.size() - 1; i++) {
            if (curr == null) {
                return null;
            }
            curr = curr.getSObject(parts[i]);
        }
        return curr != null ? curr.get(parts[parts.size() - 1]) : null;
    }

    private static Object toJsonSafeValue(Object val) {
        if (
            val == null ||
            val instanceof Boolean ||
            val instanceof Integer ||
            val instanceof Long ||
            val instanceof Decimal ||
            val instanceof Double ||
            val instanceof String ||
            val instanceof Id
        ) {
            return val;
        }
        return formatValue(val);
    }

    @TestVisible
    private static String formatValue(Object val) {
        if (val == null) {
            return '';
        }
        if (val instanceof Datetime) {
            return ((Datetime) val).formatGmt('yyyy-MM-dd\'T\'HH:mm:ss.SSS\'Z\'');
        }
        return String.valueOf(val);
    }
}
