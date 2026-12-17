import { parseApexLog } from '../logParser';
import {
    CHECKPOINT_INTERVAL,
    REPLAY_MODES,
    computeStepBack,
    computeStepForward,
    computeStepOut,
    computeStepOver,
    createReplaySession,
    extractSalesforceIds,
    findNearestStepForLine,
    findNextMatchingStep,
    getReplayStateAt,
    matchesBreakpoint
} from '../logReplayEngine';

const REPLAY_SAMPLE_LOG = [
    '62.0 APEX_CODE,FINEST;DB,INFO',
    '12:00:00.00 (1000000)|EXECUTION_STARTED',
    '12:00:00.01 (2000000)|CODE_UNIT_STARTED|[EXTERNAL]|TestTrigger',
    '12:00:00.02 (3000000)|VARIABLE_SCOPE_BEGIN|[10]|total|Decimal|false|false',
    '12:00:00.03 (4000000)|VARIABLE_ASSIGNMENT|[10]|total|100',
    '12:00:00.04 (5000000)|METHOD_ENTRY|[12]|01p000000000001|Helper.compute(Decimal)',
    '12:00:00.05 (6000000)|VARIABLE_SCOPE_BEGIN|[20]|bonus|Decimal|false|false',
    '12:00:00.06 (7000000)|VARIABLE_ASSIGNMENT|[20]|bonus|25',
    '12:00:00.07 (8000000)|VARIABLE_ASSIGNMENT|[21]|bonus|50',
    '12:00:00.08 (9000000)|SOQL_EXECUTE_BEGIN|[22]|Aggregations:0|SELECT Id FROM Account LIMIT 1',
    '12:00:00.09 (10000000)|SOQL_EXECUTE_END|[22]|Rows:1',
    '12:00:00.10 (11000000)|USER_DEBUG|[24]|DEBUG|Updated Account 0015g00000ABCDEAA5',
    '12:00:00.11 (12000000)|METHOD_EXIT|[12]|01p000000000001|Helper.compute(Decimal)',
    '12:00:00.12 (13000000)|DML_BEGIN|[14]|Op:Update|Type:Account|Rows:1',
    '12:00:00.13 (14000000)|DML_END|[14]',
    '12:00:00.14 (15000000)|EXCEPTION_THROWN|[16]|System.DmlException: Validation failed',
    '12:00:00.15 (16000000)|CODE_UNIT_FINISHED|TestTrigger',
    '12:00:00.16 (17000000)|EXECUTION_FINISHED'
].join('\n');

describe('logReplayEngine', () => {
    it('extracts valid 15/18-char Salesforce IDs while ignoring hex addresses and plain words', () => {
        const ids = extractSalesforceIds(
            'Account 0015g00000ABCDEAA5 linked to Contact 0035g00000XYZ12 at addr 0x1234567890abcdef and AccountServiceImpl'
        );
        expect(ids).toEqual(['0015g00000ABCDEAA5', '0035g00000XYZ12']);
    });

    it('tracks call stack, scoped variable lifecycle, previous-value diffs, running limits, and debug console', () => {
        const session = createReplaySession(parseApexLog(REPLAY_SAMPLE_LOG), REPLAY_MODES.ALL);
        expect(session.steps.length).toBe(17);

        // At step 7 (bonus = 50 inside Helper.compute)
        const bonusUpdateStep = session.steps.find(
            (s) => s.eventType === 'VARIABLE_ASSIGNMENT' && s.varName === 'bonus' && s.value === '50'
        );
        const stateAtBonus = getReplayStateAt(session, bonusUpdateStep.stepIndex);
        expect(stateAtBonus.callStack.map((f) => f.name)).toEqual([
            'Helper.compute(Decimal)',
            'TestTrigger',
            'Apex Execution'
        ]);
        const bonusVar = stateAtBonus.variables.find((v) => v.name === 'bonus');
        expect(bonusVar).toMatchObject({
            value: '50',
            previousValue: '25',
            isChangedThisStep: true,
            scopeLabel: 'Helper.compute(Decimal)'
        });
        expect(stateAtBonus.changedVariableNames).toEqual(['bonus']);
        expect(stateAtBonus.debugConsole).toHaveLength(0);

        // At step after USER_DEBUG (and after Helper.compute exits, bonus is out of scope)
        const dmlStep = session.steps.find((s) => s.eventType === 'DML_BEGIN');
        const stateAtDml = getReplayStateAt(session, dmlStep.stepIndex);
        expect(stateAtDml.variables.some((v) => v.name === 'bonus')).toBe(false);
        expect(stateAtDml.variables.some((v) => v.name === 'total' && v.value === '100')).toBe(true);
        expect(stateAtDml.debugConsole).toHaveLength(1);
        expect(stateAtDml.debugConsole[0].recordIds).toEqual(['0015g00000ABCDEAA5']);
        expect(stateAtDml.runningLimits.find((l) => l.name === 'SOQL Queries').used).toBe(1);
        expect(stateAtDml.runningLimits.find((l) => l.name === 'DML Statements').used).toBe(1);
    });

    it('supports Step Forward, Step Back, Step Over, Step Out, and Milestones mode', () => {
        const parsed = parseApexLog(REPLAY_SAMPLE_LOG);
        const allSession = createReplaySession(parsed, REPLAY_MODES.ALL);

        const methodEntry = allSession.steps.find((s) => s.eventType === 'METHOD_ENTRY');
        const methodExit = allSession.steps.find((s) => s.eventType === 'METHOD_EXIT');
        const dmlStep = allSession.steps.find((s) => s.eventType === 'DML_BEGIN');

        expect(computeStepForward(allSession, 0)).toBe(1);
        expect(computeStepBack(allSession, 1)).toBe(0);
        // Step over METHOD_ENTRY jumps past METHOD_EXIT to the next statement at outer depth
        expect(computeStepOver(allSession, methodEntry.stepIndex)).toBe(dmlStep.stepIndex);
        // Step out from inside Helper.compute jumps past METHOD_EXIT to DML_BEGIN
        const innerSoql = allSession.steps.find((s) => s.eventType === 'SOQL_EXECUTE_BEGIN');
        expect(computeStepOut(allSession, innerSoql.stepIndex)).toBe(methodExit.stepIndex + 1);

        const milestoneSession = createReplaySession(parsed, REPLAY_MODES.MILESTONES);
        expect(milestoneSession.steps.some((s) => s.eventType === 'VARIABLE_ASSIGNMENT')).toBe(false);
        expect(milestoneSession.steps.some((s) => s.eventType === 'SOQL_EXECUTE_BEGIN')).toBe(true);

        const nearLine = findNearestStepForLine(allSession, 12);
        expect(allSession.steps[nearLine].lineNumber).toBe(12);
    });

    it('evaluates breakpoints, conditional pauses, and watch variables accurately', () => {
        const session = createReplaySession(parseApexLog(REPLAY_SAMPLE_LOG), REPLAY_MODES.ALL);
        const bpSet = new Set([5]);
        const rules = { pauseOnError: true, pauseOnSoql: true, pauseOnDml: false, watchVarName: 'bonus' };

        expect(matchesBreakpoint(session.steps[5], bpSet, rules).hit).toBe(true);
        const nextErr = findNextMatchingStep(session, 0, 'error', bpSet, rules);
        expect(session.steps[nextErr].eventType).toBe('EXCEPTION_THROWN');
        const nextSoql = findNextMatchingStep(session, 0, 'soql', bpSet, rules);
        expect(session.steps[nextSoql].eventType).toBe('SOQL_EXECUTE_BEGIN');
    });

    it('reconstructs identical state across checkpoint boundaries (> 300 steps)', () => {
        const lines = ['62.0 APEX_CODE,FINEST', '12:00:00.00 (1000000)|EXECUTION_STARTED'];
        const totalVars = CHECKPOINT_INTERVAL + 80;
        lines.push('12:00:00.01 (1100000)|VARIABLE_SCOPE_BEGIN|[1]|counter|Integer|false|false');
        for (let i = 1; i <= totalVars; i++) {
            lines.push(`12:00:00.02 (${1100000 + i * 1000})|VARIABLE_ASSIGNMENT|[2]|counter|${i}`);
        }
        lines.push('12:00:00.99 (9000000)|EXECUTION_FINISHED');

        const session = createReplaySession(parseApexLog(lines.join('\n')), REPLAY_MODES.ALL);
        expect(session.checkpoints.length).toBeGreaterThanOrEqual(2);

        const targetIdx = CHECKPOINT_INTERVAL + 35;
        const state = getReplayStateAt(session, targetIdx);
        const counterVar = state.variables.find((v) => v.name === 'counter');
        expect(counterVar.value).toBe(String(targetIdx - 1));
        expect(counterVar.previousValue).toBe(String(targetIdx - 2));
        expect(counterVar.isChangedThisStep).toBe(true);
    });
});
