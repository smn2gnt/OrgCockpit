import { parseApexLog } from '../logParser';
import { analyzeLog, buildFlamegraphTracks, findSlowestPathIds, flattenCallTree } from '../logAnalytics';

const TREE_SAMPLE_LOG = [
    '62.0 APEX_CODE,FINEST;DB,INFO;CALLOUT,INFO',
    '12:00:00.00 (1000000)|EXECUTION_STARTED',
    '12:00:00.00 (2000000)|CODE_UNIT_STARTED|[EXTERNAL]|01q000000000001|OrderTrigger',
    '12:00:00.01 (3000000)|METHOD_ENTRY|[10]|01p000000000001|OrderHandler.handle()',
    '12:00:00.01 (4000000)|SOQL_EXECUTE_BEGIN|[15]|Aggregations:0|SELECT Id, Name FROM Account WHERE Id = :accId',
    '12:00:00.01 (5000000)|SOQL_EXECUTE_EXPLAIN|[15]|Index on Account : [Id], relative cost: 0.01',
    '12:00:00.02 (14000000)|SOQL_EXECUTE_END|[15]|Rows:2',
    '12:00:00.02 (15000000)|METHOD_ENTRY|[20]|01p000000000001|OrderHandler.heavyWork()',
    '12:00:00.02 (16000000)|SOQL_EXECUTE_BEGIN|[22]|Aggregations:0|SELECT Id,   Name  FROM Account WHERE Id = :accId',
    '12:00:00.03 (26000000)|SOQL_EXECUTE_END|[22]|Rows:2',
    '12:00:00.03 (27000000)|DML_BEGIN|[25]|Op:Update|Type:Order|Rows:5',
    '12:00:00.04 (37000000)|DML_END|[25]',
    '12:00:00.04 (38000000)|CALLOUT_REQUEST|[30]|System.HttpRequest[Endpoint=https://pay.test/charge, Method=POST]',
    '12:00:00.06 (68000000)|CALLOUT_RESPONSE|[30]|System.HttpResponse[Status=Server Error, StatusCode=500]',
    '12:00:00.07 (70000000)|METHOD_EXIT|[20]|01p000000000001|OrderHandler.heavyWork()',
    '12:00:00.07 (71000000)|USER_DEBUG|[35]|DEBUG|Done processing',
    '12:00:00.07 (72000000)|METHOD_EXIT|[10]|01p000000000001|OrderHandler.handle()',
    '12:00:00.07 (73000000)|CODE_UNIT_FINISHED|OrderTrigger',
    '12:00:00.07 (75000000)|EXECUTION_FINISHED'
].join('\n');

describe('logAnalytics', () => {
    it('computes hierarchical call tree, self vs total duration, duplicate SOQL, DML, and callout errors', () => {
        const parsed = parseApexLog(TREE_SAMPLE_LOG);
        const analysis = analyzeLog(parsed);

        expect(analysis.summary.soqlCount).toBe(2);
        expect(analysis.summary.soqlDuplicateCount).toBe(1);
        expect(analysis.summary.soqlTotalRows).toBe(4);
        expect(analysis.summary.dmlCount).toBe(1);
        expect(analysis.summary.dmlTotalRows).toBe(5);
        expect(analysis.summary.calloutCount).toBe(1);
        expect(analysis.summary.debugCount).toBe(1);
        expect(analysis.summary.totalDurationMs).toBeCloseTo(74, 1);

        expect(analysis.soqlGrouped).toHaveLength(1);
        expect(analysis.soqlGrouped[0]).toMatchObject({
            count: 2,
            isDuplicate: true,
            totalRows: 4,
            explainPlan: 'Index on Account : [Id], relative cost: 0.01'
        });

        expect(analysis.callouts[0]).toMatchObject({
            httpMethod: 'POST',
            endpoint: 'https://pay.test/charge',
            statusCode: '500',
            isError: true
        });

        expect(analysis.roots).toHaveLength(1);
        const execRoot = analysis.roots[0];
        expect(execRoot.soqlCount).toBe(2);
        expect(execRoot.dmlCount).toBe(1);
        expect(execRoot.calloutCount).toBe(1);
        // 2 + 2 SOQL rows + 5 DML rows = 9 total rows
        expect(execRoot.totalRows).toBe(9);
        expect(execRoot.selfDurationNs).toBeLessThan(execRoot.totalDurationNs);
    });

    it('gracefully auto-closes unbalanced frames on exception or EOF', () => {
        const unbalancedLog = [
            '12:00:00.00 (1000000)|CODE_UNIT_STARTED|[EXTERNAL]|TriggerA',
            '12:00:00.01 (2000000)|METHOD_ENTRY|[5]|01p000000000001|Inner.boom()',
            '12:00:00.02 (5000000)|FATAL_ERROR|System.NullPointerException: NPE',
            '12:00:00.03 (9000000)|CODE_UNIT_FINISHED|TriggerA'
        ].join('\n');

        const analysis = analyzeLog(parseApexLog(unbalancedLog));
        expect(analysis.roots).toHaveLength(1);
        const trigger = analysis.roots[0];
        const inner = trigger.children[0];
        expect(inner.label).toBe('Inner.boom()');
        expect(inner.inferredClose).toBe(true);
        expect(inner.endNs).toBe(9000000);
        expect(inner.errorCount).toBe(1);
        expect(analysis.errors).toHaveLength(1);
    });

    it('builds flamegraph tracks within zoom window and counts hidden micro-spans', () => {
        const parsed = parseApexLog(TREE_SAMPLE_LOG);
        const analysis = analyzeLog(parsed);

        const full = buildFlamegraphTracks(analysis.allSpans, analysis.timelineMarkers, {
            windowStartNs: 1000000,
            windowEndNs: 75000000
        });
        expect(full.tracks.length).toBeGreaterThanOrEqual(4);
        expect(full.axisTicks).toHaveLength(5);
        expect(full.markerPins).toHaveLength(1);

        // Micro-span test against wide artificial window
        const wide = buildFlamegraphTracks(analysis.allSpans, analysis.timelineMarkers, {
            windowStartNs: 0,
            windowEndNs: 100000000000
        });
        expect(wide.hiddenMicroSpans).toBeGreaterThan(0);
    });

    it('flattens call tree with search auto-expansion and finds slowest path', () => {
        const parsed = parseApexLog(TREE_SAMPLE_LOG);
        const analysis = analyzeLog(parsed);

        const slowest = findSlowestPathIds(analysis.roots);
        expect(slowest.size).toBeGreaterThanOrEqual(3);

        const filtered = flattenCallTree(analysis.roots, {
            expandedIds: new Set(),
            searchQuery: 'pay.test'
        });
        expect(filtered.rows.some((r) => r.label.includes('https://pay.test/charge'))).toBe(true);
        expect(filtered.rows[0].label).toBe('Apex Execution');
    });
});
