import { EVENT_CATEGORIES, parseApexLog } from '../logParser';

const SAMPLE_FULL_LOG = [
    '62.0 APEX_CODE,FINEST;APEX_PROFILING,INFO;CALLOUT,INFO;DB,INFO;SYSTEM,DEBUG;VALIDATION,INFO;WORKFLOW,INFO',
    'Execute Anonymous: AccountService.syncAccounts();',
    '12:00:00.10 (1000000)|EXECUTION_STARTED',
    '12:00:00.10 (1100000)|CODE_UNIT_STARTED|[EXTERNAL]|execute_anonymous_apex',
    '12:00:00.11 (2000000)|METHOD_ENTRY|[1]|01p5g0000001234AAA|AccountService.syncAccounts()',
    '12:00:00.12 (2500000)|VARIABLE_SCOPE_BEGIN|[5]|label|String|false|false',
    '12:00:00.13 (3000000)|VARIABLE_ASSIGNMENT|[5]|label|"Acme | Corp"|0x12ab34cd',
    '12:00:00.14 (3500000)|STATEMENT_EXECUTE|[6]',
    '12:00:00.15 (4000000)|HEAP_ALLOCATE|[6]|Bytes:128',
    "12:00:00.20 (10000000)|SOQL_EXECUTE_BEGIN|[7]|Aggregations:0|SELECT Id, Name FROM Account WHERE Name != 'A|B'",
    '12:00:00.21 (12000000)|SOQL_EXECUTE_EXPLAIN|[7]|Index on Account : [Name], cardinality: 5, relative cost: 0.12',
    '12:00:00.25 (15000000)|SOQL_EXECUTE_END|[7]|Rows:3',
    '12:00:00.26 (16000000)|DML_BEGIN|[10]|Op:Update|Type:Account|Rows:3',
    '12:00:00.30 (22000000)|DML_END|[10]',
    '12:00:00.31 (23000000)|CALLOUT_REQUEST|[14]|System.HttpRequest[Endpoint=https://api.example.com/sync, Method=POST]',
    '12:00:00.40 (43000000)|CALLOUT_RESPONSE|[14]|System.HttpResponse[Status=OK, StatusCode=200]',
    '12:00:00.41 (44000000)|FLOW_START_INTERVIEW_BEGIN|3015g0000009999|Account_After_Save',
    '12:00:00.42 (45000000)|FLOW_VALUE_ASSIGNMENT|3015g0000009999|varStatus|Active',
    '12:00:00.43 (46000000)|FLOW_ELEMENT_BEGIN|3015g0000009999|FlowRecordUpdate|Update_Child_Contacts',
    '12:00:00.45 (48000000)|FLOW_ELEMENT_END|3015g0000009999|FlowRecordUpdate|Update_Child_Contacts',
    '12:00:00.46 (49000000)|FLOW_START_INTERVIEW_END|3015g0000009999|Account_After_Save',
    '12:00:00.47 (50000000)|VALIDATION_RULE|03d5g0000000111|Require_Account_Number',
    '12:00:00.48 (51000000)|VALIDATION_FAIL',
    '12:00:00.49 (52000000)|USER_DEBUG|[18]|DEBUG|Sync complete | stage=1',
    'line2 of debug output',
    '12:00:00.50 (53000000)|EXCEPTION_THROWN|[20]|System.DmlException: Update failed.',
    '12:00:00.51 (54000000)|FATAL_ERROR|System.DmlException: Update failed.',
    'Class.AccountService.syncAccounts: line 20, column 1',
    '12:00:00.52 (55000000)|CUMULATIVE_LIMIT_USAGE',
    '12:00:00.52 (55000000)|LIMIT_USAGE_FOR_NS|(default)|',
    '  Number of SOQL queries: 1 out of 100',
    '  Number of query rows: 3 out of 50000',
    '  Number of DML statements: 1 out of 150',
    '  Number of callouts: 1 out of 100',
    '  Maximum CPU time: 45 out of 10000',
    '  Maximum heap size: 256 out of 6000000',
    '12:00:00.52 (55000000)|LIMIT_USAGE_FOR_NS|my_ns|',
    '  Number of SOQL queries: 85 out of 100',
    '12:00:00.52 (55000000)|CUMULATIVE_LIMIT_USAGE_END',
    '*** Skipped 1024 bytes of detailed log',
    '12:00:00.60 (61000000)|METHOD_EXIT|[1]|01p5g0000001234AAA|AccountService.syncAccounts()',
    '12:00:00.61 (62000000)|CODE_UNIT_FINISHED|execute_anonymous_apex',
    '12:00:00.62 (63000000)|EXECUTION_FINISHED'
].join('\n');

describe('logParser', () => {
    it('returns empty structure for blank or null input', () => {
        const empty = parseApexLog('');
        expect(empty.events).toEqual([]);
        expect(empty.lines).toEqual([]);
        expect(empty.limitBlocks).toEqual([]);
        expect(empty.metadata.eventCount).toBe(0);

        const nullRes = parseApexLog(null);
        expect(nullRes.events).toEqual([]);
    });

    it('parses API version, debug levels, Execute Anonymous header, and truncation markers', () => {
        const parsed = parseApexLog(SAMPLE_FULL_LOG);

        expect(EVENT_CATEGORIES.soql.label).toBe('SOQL');
        expect(parsed.metadata.apiVersion).toBe('62.0');
        expect(parsed.metadata.debugLevels.APEX_CODE).toBe('FINEST');
        expect(parsed.metadata.debugLevels.DB).toBe('INFO');
        expect(parsed.metadata.executeAnonymousHeader).toEqual(['AccountService.syncAccounts();']);
        expect(parsed.metadata.isTruncated).toBe(true);
        expect(parsed.metadata.truncationMessages).toEqual(['*** Skipped 1024 bytes of detailed log']);
        expect(parsed.metadata.hasVariableEvents).toBe(true);
        expect(parsed.metadata.hasStatementEvents).toBe(true);
        expect(parsed.metadata.totalDurationMs).toBeCloseTo(62, 2);
    });

    it('preserves pipe characters in VARIABLE_ASSIGNMENT, SOQL, and USER_DEBUG and attaches continuations', () => {
        const parsed = parseApexLog(SAMPLE_FULL_LOG);

        const varAssign = parsed.events.find((e) => e.eventType === 'VARIABLE_ASSIGNMENT');
        expect(varAssign.varName).toBe('label');
        expect(varAssign.value).toBe('"Acme | Corp"');
        expect(varAssign.heapAddress).toBe('0x12ab34cd');
        expect(varAssign.sourceLine).toBe(5);

        const soqlBegin = parsed.events.find((e) => e.eventType === 'SOQL_EXECUTE_BEGIN');
        expect(soqlBegin.aggregations).toBe(0);
        expect(soqlBegin.query).toBe("SELECT Id, Name FROM Account WHERE Name != 'A|B'");

        const debugEv = parsed.events.find((e) => e.eventType === 'USER_DEBUG');
        expect(debugEv.debugLevel).toBe('DEBUG');
        expect(debugEv.message).toBe('Sync complete | stage=1\nline2 of debug output');
        expect(debugEv.endLineNumber).toBe(debugEv.lineNumber + 1);

        const fatalEv = parsed.events.find((e) => e.eventType === 'FATAL_ERROR');
        expect(fatalEv.category).toBe('error');
        expect(fatalEv.exceptionType).toBe('System.DmlException');
        expect(fatalEv.message).toContain('Class.AccountService.syncAccounts: line 20, column 1');
    });

    it('parses multi-namespace LIMIT_USAGE_FOR_NS blocks and callout/DML/Flow attributes', () => {
        const parsed = parseApexLog(SAMPLE_FULL_LOG);

        expect(parsed.limitBlocks).toHaveLength(2);
        expect(parsed.limitBlocks[0].namespace).toBe('(default)');
        expect(parsed.limitBlocks[0].metrics).toHaveLength(6);
        expect(parsed.limitBlocks[0].metrics[0]).toMatchObject({
            name: 'Number of SOQL queries',
            used: 1,
            max: 100,
            percent: 1,
            severity: 'ok'
        });
        expect(parsed.limitBlocks[1].namespace).toBe('my_ns');
        expect(parsed.limitBlocks[1].metrics[0].severity).toBe('danger');
        expect(parsed.limitBlocks[1].metrics[0].percent).toBe(85);

        const dml = parsed.events.find((e) => e.eventType === 'DML_BEGIN');
        expect(dml).toMatchObject({ dmlOp: 'Update', sobjectType: 'Account', rows: 3, category: 'dml' });

        const calloutReq = parsed.events.find((e) => e.eventType === 'CALLOUT_REQUEST');
        expect(calloutReq).toMatchObject({
            httpMethod: 'POST',
            endpoint: 'https://api.example.com/sync',
            category: 'callout'
        });

        const calloutRes = parsed.events.find((e) => e.eventType === 'CALLOUT_RESPONSE');
        expect(calloutRes).toMatchObject({ status: 'OK', statusCode: '200', category: 'callout' });

        const flowVar = parsed.events.find((e) => e.eventType === 'FLOW_VALUE_ASSIGNMENT');
        expect(flowVar).toMatchObject({ varName: 'varStatus', value: 'Active', category: 'flow' });
    });
});
