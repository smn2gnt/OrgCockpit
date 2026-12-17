import { EVENT_CATEGORIES } from './logParser';
import { formatDurationMs } from './logAnalytics';

export const REPLAY_MODES = {
    ALL: 'ALL',
    MILESTONES: 'MILESTONES'
};

export const CHECKPOINT_INTERVAL = 250;

const MILESTONE_EVENT_TYPES = new Set([
    'EXECUTION_STARTED',
    'EXECUTION_FINISHED',
    'CODE_UNIT_STARTED',
    'CODE_UNIT_FINISHED',
    'METHOD_ENTRY',
    'METHOD_EXIT',
    'CONSTRUCTOR_ENTRY',
    'CONSTRUCTOR_EXIT',
    'STATIC_CONSTRUCTOR_ENTRY',
    'STATIC_CONSTRUCTOR_EXIT',
    'SOQL_EXECUTE_BEGIN',
    'SOQL_EXECUTE_END',
    'SOQL_EXECUTE_EXPLAIN',
    'SOSL_EXECUTE_BEGIN',
    'SOSL_EXECUTE_END',
    'DML_BEGIN',
    'DML_END',
    'CALLOUT_REQUEST',
    'CALLOUT_RESPONSE',
    'FLOW_CREATE_INTERVIEW_BEGIN',
    'FLOW_CREATE_INTERVIEW_END',
    'FLOW_START_INTERVIEWS_BEGIN',
    'FLOW_START_INTERVIEWS_END',
    'FLOW_START_INTERVIEW_BEGIN',
    'FLOW_START_INTERVIEW_END',
    'FLOW_ELEMENT_BEGIN',
    'FLOW_ELEMENT_END',
    'FLOW_BULK_ELEMENT_BEGIN',
    'FLOW_BULK_ELEMENT_END',
    'FLOW_ELEMENT_ERROR',
    'WF_RULE_EVAL_BEGIN',
    'WF_RULE_EVAL_END',
    'WF_CRITERIA_BEGIN',
    'WF_CRITERIA_END',
    'WF_FLOW_ACTION_BEGIN',
    'WF_FLOW_ACTION_END',
    'WF_FLOW_ACTION_ERROR',
    'VALIDATION_FAIL',
    'USER_DEBUG',
    'EXCEPTION_THROWN',
    'FATAL_ERROR',
    'LIMIT_USAGE_FOR_NS'
]);

const ALL_SKIPPED_EVENT_TYPES = new Set([
    'HEAP_ALLOCATE',
    'CUMULATIVE_LIMIT_USAGE',
    'CUMULATIVE_LIMIT_USAGE_END',
    'CUMULATIVE_PROFILING',
    'CUMULATIVE_PROFILING_BEGIN',
    'CUMULATIVE_PROFILING_END'
]);

const SF_ID_CANDIDATE_RE = /\b([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)\b/g;

export function extractSalesforceIds(text) {
    if (!text || typeof text !== 'string') return [];
    const seen = new Set();
    const out = [];
    SF_ID_CANDIDATE_RE.lastIndex = 0;
    let match;
    while ((match = SF_ID_CANDIDATE_RE.exec(text)) !== null) {
        const candidate = match[1];
        const idx = match.index;
        if (/^0x/i.test(candidate)) continue;
        if (idx >= 2 && text.slice(idx - 2, idx).toLowerCase() === '0x') continue;
        const digitCount = (candidate.match(/\d/g) || []).length;
        const hasLetter = /[a-zA-Z]/.test(candidate);
        if (digitCount < 3 || !hasLetter) continue;
        if (!seen.has(candidate)) {
            seen.add(candidate);
            out.push(candidate);
        }
    }
    return out;
}

function getCategoryMeta(categoryKey) {
    return EVENT_CATEGORIES[categoryKey] || EVENT_CATEGORIES.system;
}

function shouldIncludeEvent(ev, mode) {
    if (mode === REPLAY_MODES.MILESTONES) {
        return MILESTONE_EVENT_TYPES.has(ev.eventType);
    }
    return !ALL_SKIPPED_EVENT_TYPES.has(ev.eventType);
}

function findStackMatchIndex(stack, step) {
    if (step.name && (step.pairKey === 'METHOD' || step.pairKey === 'CODE_UNIT' || step.pairKey === 'CONSTRUCTOR')) {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].pairKey === step.pairKey && stack[i].name === step.name) {
                return i;
            }
        }
    }
    for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].pairKey === step.pairKey) {
            return i;
        }
    }
    return -1;
}

function cloneVarMap(map) {
    const out = new Map();
    for (const [k, v] of map.entries()) {
        out.set(k, { ...v });
    }
    return out;
}

function cloneRuntimeState(state) {
    return {
        callStack: state.callStack.map((frame) => ({
            ...frame,
            localVars: cloneVarMap(frame.localVars)
        })),
        globalVars: cloneVarMap(state.globalVars),
        counters: { ...state.counters },
        latestLimitBlock: state.latestLimitBlock,
        debugCount: state.debugCount
    };
}

function createEmptyRuntimeState() {
    return {
        callStack: [],
        globalVars: new Map(),
        counters: {
            soqlCount: 0,
            soqlRows: 0,
            dmlCount: 0,
            dmlRows: 0,
            calloutCount: 0,
            debugCount: 0,
            errorCount: 0,
            heapBytes: 0
        },
        latestLimitBlock: null,
        debugCount: 0
    };
}

function upsertVariable(state, varName, updates, step) {
    if (!varName) return null;
    const rootName = varName.includes('.') ? varName.split('.')[0] : varName;

    let targetMap = state.globalVars;
    let scopeLabel = 'Global / Flow';

    if (state.callStack.length > 0) {
        let matchedFrame = null;
        for (let i = state.callStack.length - 1; i >= 0; i--) {
            const frame = state.callStack[i];
            if (frame.localVars.has(varName) || frame.localVars.has(rootName)) {
                matchedFrame = frame;
                break;
            }
        }
        const chosenFrame = matchedFrame || state.callStack[state.callStack.length - 1];
        targetMap = chosenFrame.localVars;
        scopeLabel = chosenFrame.name;
    }

    const existing = targetMap.get(varName);
    const previousValue = existing ? existing.value : undefined;
    const nextEntry = {
        key: `${scopeLabel}::${varName}`,
        name: varName,
        varType: updates.varType !== undefined ? updates.varType : existing ? existing.varType : '',
        value: updates.value !== undefined ? updates.value : existing ? existing.value : 'null',
        previousValue,
        scopeLabel,
        isStatic: updates.isStatic !== undefined ? updates.isStatic : existing ? existing.isStatic : false,
        lastUpdatedStep: step.stepIndex,
        lineNumber: step.lineNumber,
        recordIds: extractSalesforceIds(updates.value !== undefined ? updates.value : existing ? existing.value : '')
    };
    targetMap.set(varName, nextEntry);
    return nextEntry.key;
}

function applyStepToState(state, step, frameSeqBox, recordChange = false) {
    const changedKeys = [];

    if (step.heapDeltaBytes) {
        state.counters.heapBytes += step.heapDeltaBytes;
    }

    if (step.role === 'start') {
        frameSeqBox.seq += 1;
        state.callStack.push({
            frameId: `frame_${step.stepIndex}_${frameSeqBox.seq}`,
            depth: state.callStack.length,
            pairKey: step.pairKey,
            name: step.name || step.label,
            eventType: step.eventType,
            category: step.category,
            categoryLabel: step.categoryLabel,
            categoryBadgeClass: step.categoryBadgeClass,
            startNs: step.timestampNs,
            startStepIndex: step.stepIndex,
            startLineNumber: step.lineNumber,
            sourceLine: step.sourceLine,
            localVars: new Map()
        });
    } else if (step.role === 'end') {
        const matchIdx = findStackMatchIndex(state.callStack, step);
        if (matchIdx >= 0) {
            state.callStack.length = matchIdx;
        }
    }

    switch (step.eventType) {
        case 'VARIABLE_SCOPE_BEGIN': {
            const key = upsertVariable(
                state,
                step.varName,
                {
                    varType: step.varType || 'Object',
                    value: step.isReference ? '(unassigned)' : 'null',
                    isStatic: step.isStatic
                },
                step
            );
            if (recordChange && key) changedKeys.push(key);
            break;
        }
        case 'VARIABLE_ASSIGNMENT': {
            const key = upsertVariable(
                state,
                step.varName,
                {
                    value: step.value
                },
                step
            );
            if (recordChange && key) changedKeys.push(key);
            break;
        }
        case 'FLOW_VALUE_ASSIGNMENT': {
            if (step.varName) {
                const key = upsertVariable(
                    state,
                    step.varName,
                    {
                        varType: 'Flow Variable',
                        value: step.value
                    },
                    step
                );
                if (recordChange && key) changedKeys.push(key);
            }
            break;
        }
        case 'SOQL_EXECUTE_BEGIN':
        case 'SOSL_EXECUTE_BEGIN':
            state.counters.soqlCount += 1;
            break;
        case 'SOQL_EXECUTE_END':
        case 'SOSL_EXECUTE_END':
            if (step.rows !== null && step.rows !== undefined) {
                state.counters.soqlRows += step.rows;
            }
            break;
        case 'DML_BEGIN':
            state.counters.dmlCount += 1;
            if (step.rows !== null && step.rows !== undefined) {
                state.counters.dmlRows += step.rows;
            }
            break;
        case 'CALLOUT_REQUEST':
            state.counters.calloutCount += 1;
            break;
        case 'USER_DEBUG':
            state.counters.debugCount += 1;
            state.debugCount += 1;
            break;
        case 'LIMIT_USAGE_FOR_NS':
            if (step.limitBlock) {
                state.latestLimitBlock = step.limitBlock;
            }
            break;
        default:
            break;
    }

    if (step.category === 'error') {
        state.counters.errorCount += 1;
    }

    return changedKeys;
}

export function createReplaySession(parsedLog, mode = REPLAY_MODES.ALL) {
    const events = (parsedLog && parsedLog.events) || [];
    const metadata = (parsedLog && parsedLog.metadata) || {
        startNs: 0,
        endNs: 0,
        totalDurationMs: 0,
        hasVariableEvents: false
    };
    const limitBlockByEventIndex = new Map();
    for (const block of (parsedLog && parsedLog.limitBlocks) || []) {
        limitBlockByEventIndex.set(block.eventIndex, block);
    }

    const steps = [];
    const eventIndexToStepIndex = new Map();
    const lineNumberToStepIndex = new Map();
    const allDebugEntries = [];

    let pendingHeapBytes = 0;
    const depthStack = [];

    for (const ev of events) {
        if (ev.eventType === 'HEAP_ALLOCATE') {
            pendingHeapBytes += ev.bytes || 0;
            continue;
        }
        if (!shouldIncludeEvent(ev, mode)) {
            continue;
        }

        const stepIndex = steps.length;
        const depthBefore = depthStack.length;
        if (ev.role === 'start') {
            depthStack.push({ pairKey: ev.pairKey, name: ev.name || ev.label });
        } else if (ev.role === 'end') {
            const matchIdx = findStackMatchIndex(depthStack, ev);
            if (matchIdx >= 0) {
                depthStack.length = matchIdx;
            }
        }
        const depthAfter = depthStack.length;
        const cat = getCategoryMeta(ev.category);

        const step = {
            stepIndex,
            eventIndex: ev.index,
            lineNumber: ev.lineNumber,
            endLineNumber: ev.endLineNumber,
            timestampStr: ev.timestampStr,
            timestampNs: ev.timestampNs,
            offsetNs: ev.offsetNs,
            offsetLabel: formatDurationMs(ev.offsetNs),
            eventType: ev.eventType,
            category: ev.category,
            categoryLabel: cat.label,
            categoryBadgeClass: cat.badgeClass,
            role: ev.role,
            pairKey: ev.pairKey,
            name: ev.name || '',
            label: ev.label || ev.eventType,
            detail: ev.detail || ev.label || '',
            sourceLine: ev.sourceLine,
            varName: ev.varName || '',
            varType: ev.varType || '',
            value: ev.value || '',
            isReference: ev.isReference || false,
            isStatic: ev.isStatic || false,
            heapAddress: ev.heapAddress || '',
            query: ev.query || '',
            rows: ev.rows,
            dmlOp: ev.dmlOp || '',
            sobjectType: ev.sobjectType || '',
            endpoint: ev.endpoint || '',
            httpMethod: ev.httpMethod || '',
            status: ev.status || '',
            statusCode: ev.statusCode || '',
            debugLevel: ev.debugLevel || '',
            message: ev.message || '',
            exceptionType: ev.exceptionType || '',
            explainPlan: ev.explainPlan || '',
            namespace: ev.namespace || '',
            limitBlock: limitBlockByEventIndex.get(ev.index) || null,
            depthBefore,
            depthAfter,
            visualDepth: ev.role === 'end' ? depthAfter : depthBefore,
            heapDeltaBytes: pendingHeapBytes
        };
        pendingHeapBytes = 0;

        steps.push(step);
        eventIndexToStepIndex.set(ev.index, stepIndex);
        if (!lineNumberToStepIndex.has(ev.lineNumber)) {
            lineNumberToStepIndex.set(ev.lineNumber, stepIndex);
        }

        if (ev.eventType === 'USER_DEBUG') {
            const msg = ev.message || ev.label || '';
            allDebugEntries.push({
                id: `dbg_${stepIndex}`,
                stepIndex,
                lineNumber: ev.lineNumber,
                timestampStr: ev.timestampStr,
                offsetLabel: step.offsetLabel,
                debugLevel: ev.debugLevel || 'DEBUG',
                message: msg,
                recordIds: extractSalesforceIds(msg)
            });
        }
    }

    // Build periodic checkpoints every CHECKPOINT_INTERVAL steps
    const checkpoints = [];
    const runningState = createEmptyRuntimeState();
    const frameSeqBox = { seq: 0 };

    for (let i = 0; i < steps.length; i++) {
        if (i % CHECKPOINT_INTERVAL === 0) {
            checkpoints.push(cloneRuntimeState(runningState));
        }
        applyStepToState(runningState, steps[i], frameSeqBox, false);
    }

    // Build compact mini-map markers for scrubber track
    const miniMapMarkers = [];
    const total = Math.max(1, steps.length - 1);
    for (const s of steps) {
        let kind = '';
        if (s.category === 'error') kind = 'error';
        else if (s.eventType === 'SOQL_EXECUTE_BEGIN' || s.eventType === 'SOSL_EXECUTE_BEGIN') kind = 'soql';
        else if (s.eventType === 'DML_BEGIN') kind = 'dml';
        else if (s.eventType === 'USER_DEBUG') kind = 'debug';
        else if (s.eventType === 'CALLOUT_REQUEST') kind = 'callout';

        if (kind) {
            miniMapMarkers.push({
                id: `mm_${s.stepIndex}`,
                stepIndex: s.stepIndex,
                kind,
                markerClass: `scrubber-marker marker-${kind}`,
                markerStyle: `left: ${((s.stepIndex / total) * 100).toFixed(2)}%;`,
                title: `Step ${s.stepIndex + 1}: ${s.eventType} — ${s.label}`
            });
        }
    }
    const cappedMarkers =
        miniMapMarkers.length <= 160
            ? miniMapMarkers
            : miniMapMarkers.filter(
                  (m, idx) => m.kind === 'error' || idx % Math.ceil(miniMapMarkers.length / 160) === 0
              );

    return {
        mode,
        metadata,
        steps,
        checkpoints,
        allDebugEntries,
        miniMapMarkers: cappedMarkers,
        eventIndexToStepIndex,
        lineNumberToStepIndex
    };
}

function binarySearchStepIndex(steps, field, target) {
    let lo = 0;
    let hi = steps.length - 1;
    let ans = steps.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (steps[mid][field] >= target) {
            ans = mid;
            hi = mid - 1;
        } else {
            lo = mid + 1;
        }
    }
    return ans;
}

export function findStepForEventIndex(session, eventIndex) {
    if (!session || !session.steps.length) return 0;
    if (session.eventIndexToStepIndex.has(eventIndex)) {
        return session.eventIndexToStepIndex.get(eventIndex);
    }
    return binarySearchStepIndex(session.steps, 'eventIndex', eventIndex);
}

export function findNearestStepForLine(session, lineNumber) {
    if (!session || !session.steps.length) return 0;
    if (session.lineNumberToStepIndex.has(lineNumber)) {
        return session.lineNumberToStepIndex.get(lineNumber);
    }
    return binarySearchStepIndex(session.steps, 'lineNumber', lineNumber);
}

function buildRunningLimits(state, elapsedMs, latestBlock) {
    const blockMap = new Map();
    if (latestBlock && Array.isArray(latestBlock.metrics)) {
        for (const m of latestBlock.metrics) {
            blockMap.set(m.name.toLowerCase(), m);
        }
    }

    const pickMetric = (label, observedUsed, fallbackMax, blockKeySubstring) => {
        let blockMatch = null;
        if (blockKeySubstring) {
            for (const [k, m] of blockMap.entries()) {
                if (k.includes(blockKeySubstring)) {
                    blockMatch = m;
                    break;
                }
            }
        }
        const used = blockMatch ? Math.max(observedUsed, blockMatch.used) : observedUsed;
        const max = blockMatch ? blockMatch.max : fallbackMax;
        const rawPct = max > 0 ? (used / max) * 100 : 0;
        const percent = Math.round(rawPct * 10) / 10;
        const severity = percent >= 80 ? 'danger' : percent >= 50 ? 'warn' : 'ok';
        return {
            name: label,
            used,
            max,
            percent,
            barStyle: `width: ${Math.min(100, Math.max(used > 0 ? 2 : 0, percent)).toFixed(1)}%;`,
            barClass: `limit-bar-fill severity-${severity}`,
            severityClass: `limit-pct severity-${severity}`
        };
    };

    return [
        pickMetric('SOQL Queries', state.counters.soqlCount, 100, 'number of soql queries'),
        pickMetric('Query Rows', state.counters.soqlRows, 50000, 'number of query rows'),
        pickMetric('DML Statements', state.counters.dmlCount, 150, 'number of dml statements'),
        pickMetric('DML Rows', state.counters.dmlRows, 10000, 'number of dml rows'),
        pickMetric('Callouts', state.counters.calloutCount, 100, 'number of callouts'),
        pickMetric('Heap Size (B)', state.counters.heapBytes, 6000000, 'maximum heap size'),
        pickMetric('Elapsed Time (ms)', Math.round(elapsedMs * 10) / 10, 10000, 'maximum cpu time')
    ];
}

export function getReplayStateAt(session, targetStepIndex, windowRadius = 40) {
    const steps = (session && session.steps) || [];
    if (steps.length === 0) {
        return {
            stepIndex: 0,
            totalSteps: 0,
            currentStep: null,
            elapsedMs: 0,
            elapsedLabel: '0.00 ms',
            progressPct: 0,
            callStack: [],
            variables: [],
            changedVariableNames: [],
            runningLimits: [],
            debugConsole: [],
            visibleWindow: {
                startIndex: 0,
                endIndex: -1,
                steps: []
            }
        };
    }

    const idx = Math.max(0, Math.min(steps.length - 1, Number(targetStepIndex) || 0));
    const checkpointIdx = Math.floor(idx / CHECKPOINT_INTERVAL);
    const baseState = session.checkpoints[checkpointIdx]
        ? cloneRuntimeState(session.checkpoints[checkpointIdx])
        : createEmptyRuntimeState();

    const startStep = checkpointIdx * CHECKPOINT_INTERVAL;
    const frameSeqBox = { seq: idx };
    let changedKeys = [];

    for (let i = startStep; i <= idx; i++) {
        const isTarget = i === idx;
        changedKeys = applyStepToState(baseState, steps[i], frameSeqBox, isTarget);
    }

    const changedSet = new Set(changedKeys);
    const currentStep = steps[idx];
    const elapsedNs = Math.max(0, currentStep.offsetNs);
    const elapsedMs = elapsedNs / 1e6;

    // Top-of-stack first
    const callStack = [...baseState.callStack].reverse().map((frame, stackPos) => ({
        frameId: frame.frameId,
        depth: frame.depth,
        isTop: stackPos === 0,
        name: frame.name,
        eventType: frame.eventType,
        category: frame.category,
        categoryLabel: frame.categoryLabel,
        categoryBadgeClass: frame.categoryBadgeClass,
        startStepIndex: frame.startStepIndex,
        startLineNumber: frame.startLineNumber,
        sourceLine: frame.sourceLine,
        elapsedLabel: formatDurationMs(Math.max(0, currentStep.timestampNs - frame.startNs)),
        varCount: frame.localVars.size
    }));

    // Collect variables from top frame down to outer frames, then globalVars
    const variables = [];
    const changedVariableNames = [];
    for (let i = baseState.callStack.length - 1; i >= 0; i--) {
        const frame = baseState.callStack[i];
        const isCurrentFrame = i === baseState.callStack.length - 1;
        for (const v of frame.localVars.values()) {
            const isChangedThisStep = changedSet.has(v.key);
            if (isChangedThisStep) {
                changedVariableNames.push(v.name);
            }
            variables.push({
                ...v,
                isCurrentScope: isCurrentFrame,
                isChangedThisStep,
                hasPreviousValue: isChangedThisStep && v.previousValue !== undefined,
                hasRecordIds: v.recordIds.length > 0,
                rowClass: isChangedThisStep ? 'var-row var-changed' : 'var-row'
            });
        }
    }
    for (const v of baseState.globalVars.values()) {
        const isChangedThisStep = changedSet.has(v.key);
        if (isChangedThisStep) {
            changedVariableNames.push(v.name);
        }
        variables.push({
            ...v,
            isCurrentScope: baseState.callStack.length === 0,
            isChangedThisStep,
            hasPreviousValue: isChangedThisStep && v.previousValue !== undefined,
            hasRecordIds: v.recordIds.length > 0,
            rowClass: isChangedThisStep ? 'var-row var-changed' : 'var-row'
        });
    }

    const debugConsole = session.allDebugEntries.slice(0, baseState.debugCount);
    const runningLimits = buildRunningLimits(baseState, elapsedMs, baseState.latestLimitBlock);

    const winStart = Math.max(0, idx - windowRadius);
    const winEnd = Math.min(steps.length - 1, idx + windowRadius);
    const windowSteps = [];
    for (let i = winStart; i <= winEnd; i++) {
        const s = steps[i];
        windowSteps.push({
            stepIndex: s.stepIndex,
            stepNumber: s.stepIndex + 1,
            lineNumber: s.lineNumber,
            offsetLabel: s.offsetLabel,
            eventType: s.eventType,
            category: s.category,
            categoryLabel: s.categoryLabel,
            categoryBadgeClass: s.categoryBadgeClass,
            label: s.label,
            isCurrent: i === idx,
            indentStyle: `padding-left: ${Math.min(10, s.visualDepth) * 12 + 4}px;`
        });
    }

    return {
        stepIndex: idx,
        totalSteps: steps.length,
        currentStep,
        elapsedMs,
        elapsedLabel: formatDurationMs(elapsedNs),
        progressPct: steps.length > 1 ? Math.round((idx / (steps.length - 1)) * 1000) / 10 : 100,
        callStack,
        variables,
        changedVariableNames,
        runningLimits,
        debugConsole,
        visibleWindow: {
            startIndex: winStart,
            endIndex: winEnd,
            steps: windowSteps
        }
    };
}

export function computeStepForward(session, currentStepIndex) {
    const steps = (session && session.steps) || [];
    if (!steps.length) return 0;
    return Math.min(steps.length - 1, (Number(currentStepIndex) || 0) + 1);
}

export function computeStepBack(session, currentStepIndex) {
    const steps = (session && session.steps) || [];
    if (!steps.length) return 0;
    return Math.max(0, (Number(currentStepIndex) || 0) - 1);
}

export function computeStepOver(session, currentStepIndex) {
    const steps = (session && session.steps) || [];
    if (!steps.length) return 0;
    const idx = Math.max(0, Math.min(steps.length - 1, Number(currentStepIndex) || 0));
    if (idx >= steps.length - 1) return idx;

    const current = steps[idx];
    if (current.role === 'start') {
        const targetDepth = current.depthBefore;
        for (let j = idx + 1; j < steps.length; j++) {
            if (steps[j].depthBefore <= targetDepth) {
                return j;
            }
        }
        return steps.length - 1;
    }

    return idx + 1;
}

export function computeStepOut(session, currentStepIndex) {
    const steps = (session && session.steps) || [];
    if (!steps.length) return 0;
    const idx = Math.max(0, Math.min(steps.length - 1, Number(currentStepIndex) || 0));
    if (idx >= steps.length - 1) return idx;

    const current = steps[idx];
    const currentDepth = current.depthBefore;
    if (currentDepth <= 0) {
        return steps.length - 1;
    }

    for (let j = idx + 1; j < steps.length; j++) {
        if (steps[j].depthBefore < currentDepth) {
            return j;
        }
    }
    return steps.length - 1;
}

export function matchesBreakpoint(step, breakpointsSet, rules = {}) {
    if (!step) return { hit: false, reason: '' };
    if (breakpointsSet && breakpointsSet.has(step.stepIndex)) {
        return { hit: true, reason: `Breakpoint at Step #${step.stepIndex + 1} (Line ${step.lineNumber})` };
    }
    if (rules.pauseOnError && step.category === 'error') {
        return { hit: true, reason: `Paused on Error: ${step.eventType}` };
    }
    if (rules.pauseOnSoql && (step.eventType === 'SOQL_EXECUTE_BEGIN' || step.eventType === 'SOSL_EXECUTE_BEGIN')) {
        return { hit: true, reason: `Paused on SOQL (Line ${step.lineNumber})` };
    }
    if (rules.pauseOnDml && step.eventType === 'DML_BEGIN') {
        return { hit: true, reason: `Paused on DML ${step.dmlOp || ''} ${step.sobjectType || ''}`.trim() };
    }
    const watch = (rules.watchVarName || '').trim().toLowerCase();
    if (
        watch &&
        (step.eventType === 'VARIABLE_ASSIGNMENT' || step.eventType === 'FLOW_VALUE_ASSIGNMENT') &&
        (step.varName || '').toLowerCase().includes(watch)
    ) {
        return { hit: true, reason: `Watch match: ${step.varName} = ${step.value}` };
    }
    return { hit: false, reason: '' };
}

export function findNextMatchingStep(session, fromStepIndex, kind, breakpointsSet, rules = {}) {
    const steps = (session && session.steps) || [];
    if (!steps.length) return -1;
    const start = Math.max(0, (Number(fromStepIndex) || 0) + 1);

    for (let i = start; i < steps.length; i++) {
        const s = steps[i];
        if (kind === 'error' && s.category === 'error') return i;
        if (kind === 'soql' && (s.eventType === 'SOQL_EXECUTE_BEGIN' || s.eventType === 'SOSL_EXECUTE_BEGIN')) {
            return i;
        }
        if (kind === 'dml' && s.eventType === 'DML_BEGIN') return i;
        if (kind === 'debug' && s.eventType === 'USER_DEBUG') return i;
        if (kind === 'breakpoint' && matchesBreakpoint(s, breakpointsSet, rules).hit) return i;
    }
    return -1;
}
