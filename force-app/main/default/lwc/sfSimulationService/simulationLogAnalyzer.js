const EVENT_LINE_RE = /^(\d{2}:\d{2}:\d{2}\.\d{1,3})\s*\((\d+)\)\|([A-Z0-9_]+)(?:\|(.*))?$/;
const HEADER_LEVELS_RE = /^(\d+\.\d+)\s+([A-Z_]+,[A-Z]+(?:;[A-Z_]+,[A-Z]+)*)\s*$/;

function parseDmlTokens(tokens) {
    let op = '';
    let sobjectType = '';
    let rows = null;
    tokens.forEach((tok) => {
        const trimmed = String(tok || '').trim();
        if (trimmed.startsWith('Op:')) {
            op = trimmed.slice(3).trim();
        } else if (trimmed.startsWith('Type:')) {
            sobjectType = trimmed.slice(5).trim();
        } else if (trimmed.startsWith('Rows:')) {
            const parsed = Number(trimmed.slice(5).trim());
            if (!Number.isNaN(parsed)) {
                rows = parsed;
            }
        }
    });
    return { op, sobjectType, rows };
}

function parseLogLevels(lines) {
    const levels = {};
    for (let i = 0; i < Math.min(10, lines.length); i++) {
        const m = HEADER_LEVELS_RE.exec(String(lines[i] || '').trim());
        if (m) {
            m[2].split(';').forEach((pair) => {
                const [cat, lvl] = pair.split(',');
                if (cat && lvl) {
                    levels[cat.trim().toUpperCase()] = lvl.trim().toUpperCase();
                }
            });
            break;
        }
    }
    return levels;
}

function extractTriggerInfo(detail) {
    // Examples: "AccountTrigger on Account trigger event BeforeUpdate for [001...]"
    const str = String(detail || '').trim();
    const parts = str.split('|');
    const last = parts[parts.length - 1] || str;
    const m = /^([^\s]+)\s+on\s+([^\s]+)\s+trigger\s+event\s+([^\s]+)(?:\s+for\s+\[([^\]]+)\])?/i.exec(last);
    if (m) {
        const rawIds = m[4]
            ? m[4]
                  .split(',')
                  .map((s) => s.trim())
                  .filter((s) => /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(s))
            : [];
        return {
            isTrigger: true,
            name: m[1],
            sobjectType: m[2],
            triggerEvent: m[3],
            recordIds: rawIds
        };
    }
    if (last.toLowerCase().includes('trigger event')) {
        return {
            isTrigger: true,
            name: last,
            sobjectType: '',
            triggerEvent: '',
            recordIds: []
        };
    }
    return { isTrigger: false, name: last, recordIds: [] };
}

function addFieldAttribution(map, fieldName, entry) {
    const clean = String(fieldName || '').trim();
    if (!clean) return;
    // Handle dotted paths like Record.Field__c or $Record.Field__c -> extract field API name
    const dotIdx = clean.lastIndexOf('.');
    const apiName = dotIdx !== -1 ? clean.slice(dotIdx + 1) : clean;
    const key = apiName.toLowerCase();
    if (!key) return;
    if (!map.has(key)) {
        map.set(key, []);
    }
    map.get(key).push({
        fieldApiName: apiName,
        ...entry
    });
}

function normalizeQuery(soql) {
    return String(soql || '')
        .replace(/\s+/g, ' ')
        .trim();
}

export function analyzeSimulationLog(rawLogBody, { txId = '', objectApiName = '' } = {}) {
    const emptyResult = {
        hasLog: false,
        matchedTxId: false,
        logLevels: {},
        lowWorkflowLevelHint: false,
        executionSteps: [],
        cascadingDml: [],
        validationRules: [],
        workflowActions: [],
        soqlQueries: [],
        debugLines: [],
        exceptions: [],
        fieldAttributions: new Map(),
        logRelatedRecords: [],
        relatedDmlTargets: [],
        summary: {
            triggersCount: 0,
            flowsCount: 0,
            validationPassCount: 0,
            validationFailCount: 0,
            workflowCount: 0,
            cascadingDmlCount: 0,
            otherObjectDmlCount: 0,
            soqlCount: 0,
            duplicateSoqlCount: 0,
            debugCount: 0,
            exceptionCount: 0
        }
    };

    if (!rawLogBody || typeof rawLogBody !== 'string' || !rawLogBody.trim()) {
        return emptyResult;
    }

    const lines = rawLogBody.split(/\r?\n/);
    const logLevels = parseLogLevels(lines);
    const workflowLevel = logLevels.WORKFLOW || '';
    const lowWorkflowLevelHint = Boolean(workflowLevel && workflowLevel !== 'FINER' && workflowLevel !== 'FINEST');

    let startLineIdx = -1;
    let endLineIdx = -1;
    if (txId) {
        const beginMarker = `ORGCOCKPIT_SIM_BEGIN:${txId}`;
        const endMarker = `ORGCOCKPIT_SIM_END:${txId}`;
        for (let i = 0; i < lines.length; i++) {
            if (startLineIdx === -1 && lines[i].includes(beginMarker)) {
                startLineIdx = i + 1;
            } else if (startLineIdx !== -1 && lines[i].includes(endMarker)) {
                endLineIdx = i;
                break;
            }
        }
    }

    const matchedTxId = startLineIdx !== -1;
    const sliceStart = matchedTxId ? startLineIdx : 0;
    const sliceEnd = matchedTxId && endLineIdx !== -1 ? endLineIdx : lines.length;

    const executionSteps = [];
    const cascadingDml = [];
    const validationRules = [];
    const workflowActions = [];
    const soqlQueries = [];
    const debugLines = [];
    const exceptions = [];
    const fieldAttributions = new Map();
    const logRelatedRecords = [];
    const seenLogRelKeys = new Set();

    const triggerStack = [];
    const flowStack = [];
    const codeUnitStack = [];
    const soqlStack = [];
    const dmlStack = [];
    let pendingValidation = null;
    const queryCounts = new Map();
    const targetObjLower = String(objectApiName || '').toLowerCase();

    for (let i = sliceStart; i < sliceEnd; i++) {
        const line = lines[i];
        const m = EVENT_LINE_RE.exec(line);
        if (!m) continue;

        const timestampNs = Number(m[2]);
        const eventType = m[3];
        const rawPayload = m[4] || '';
        const parts = rawPayload ? rawPayload.split('|') : [];
        const lineNumber = i + 1;

        if (eventType === 'CODE_UNIT_STARTED') {
            const trig = extractTriggerInfo(rawPayload);
            if (trig.isTrigger) {
                const step = {
                    id: `step_${executionSteps.length + 1}`,
                    kind: 'Trigger',
                    badgeClass: 'type-badge custom',
                    name: trig.name,
                    detail: `${trig.sobjectType ? trig.sobjectType + ' ' : ''}${trig.triggerEvent}`.trim(),
                    startNs: timestampNs,
                    durationMs: 0,
                    soqlCount: 0,
                    dmlCount: 0,
                    lineNumber
                };
                executionSteps.push(step);
                triggerStack.push(step);
                codeUnitStack.push({
                    type: 'Trigger',
                    name: `${trig.name}${trig.triggerEvent ? ' (' + trig.triggerEvent + ')' : ''}`
                });
                if (
                    trig.recordIds &&
                    trig.recordIds.length > 0 &&
                    trig.sobjectType &&
                    (!targetObjLower || trig.sobjectType.toLowerCase() !== targetObjLower)
                ) {
                    const act = String(trig.triggerEvent || '')
                        .toLowerCase()
                        .includes('insert')
                        ? 'Inserted'
                        : String(trig.triggerEvent || '')
                                .toLowerCase()
                                .includes('delete')
                          ? 'Deleted'
                          : 'Updated';
                    trig.recordIds.slice(0, 50).forEach((rid) => {
                        const key = `${rid}:${act}`;
                        if (!seenLogRelKeys.has(key)) {
                            seenLogRelKeys.add(key);
                            logRelatedRecords.push({
                                objectApiName: trig.sobjectType,
                                recordId: rid,
                                displayName: rid,
                                action: act,
                                isNewRecord: act === 'Inserted',
                                source: `${trig.name} (${trig.triggerEvent || 'Trigger'})`,
                                changedFields: [],
                                populatedFields: []
                            });
                        }
                    });
                }
            } else {
                codeUnitStack.push({ type: 'Apex', name: trig.name || 'Apex Code' });
            }
        } else if (eventType === 'CODE_UNIT_FINISHED') {
            if (codeUnitStack.length > 0) {
                const popped = codeUnitStack.pop();
                if (popped.type === 'Trigger' && triggerStack.length > 0) {
                    const tStep = triggerStack.pop();
                    tStep.durationMs = Math.max(0, Math.round(((timestampNs - tStep.startNs) / 1e6) * 100) / 100);
                }
            }
        } else if (eventType === 'FLOW_START_INTERVIEW_BEGIN' || eventType === 'FLOW_CREATE_INTERVIEW_BEGIN') {
            const flowName = (parts[parts.length - 1] || parts[1] || parts[0] || 'Flow').trim();
            if (eventType === 'FLOW_START_INTERVIEW_BEGIN') {
                const step = {
                    id: `step_${executionSteps.length + 1}`,
                    kind: 'Flow',
                    badgeClass: 'type-badge good',
                    name: flowName,
                    detail: 'Flow Interview',
                    startNs: timestampNs,
                    durationMs: 0,
                    elementsCount: 0,
                    lineNumber
                };
                executionSteps.push(step);
                flowStack.push(step);
            } else if (flowStack.length === 0) {
                flowStack.push({ name: flowName, synthetic: true, elementsCount: 0 });
            }
        } else if (eventType === 'FLOW_START_INTERVIEW_END') {
            if (flowStack.length > 0) {
                const fStep = flowStack.pop();
                if (!fStep.synthetic) {
                    fStep.durationMs = Math.max(0, Math.round(((timestampNs - fStep.startNs) / 1e6) * 100) / 100);
                }
            }
        } else if (eventType === 'FLOW_ELEMENT_BEGIN') {
            if (flowStack.length > 0) {
                flowStack[flowStack.length - 1].elementsCount =
                    (flowStack[flowStack.length - 1].elementsCount || 0) + 1;
            }
        } else if (eventType === 'FLOW_VALUE_ASSIGNMENT') {
            // Format: FLOW_VALUE_ASSIGNMENT|<interviewId>|<varOrField>|<value>
            const varOrField = (parts[1] || parts[0] || '').trim();
            const val = parts.slice(2).join('|').trim();
            const activeFlow = flowStack.length > 0 ? flowStack[flowStack.length - 1].name : 'Record-Triggered Flow';
            if (varOrField && !varOrField.startsWith('var')) {
                addFieldAttribution(fieldAttributions, varOrField, {
                    sourceType: 'Flow',
                    sourceName: activeFlow,
                    value: val,
                    lineNumber
                });
            }
        } else if (eventType === 'VALIDATION_RULE') {
            const ruleName = (parts[1] || parts[0] || 'Validation Rule').trim();
            pendingValidation = {
                id: `val_${validationRules.length + 1}`,
                name: ruleName,
                formula: '',
                status: 'Evaluated',
                passed: true,
                lineNumber
            };
        } else if (eventType === 'VALIDATION_FORMULA') {
            if (pendingValidation) {
                pendingValidation.formula = parts
                    .slice(0, parts.length > 1 ? parts.length - 1 : 1)
                    .join('|')
                    .trim();
            }
        } else if (eventType === 'VALIDATION_PASS' || eventType === 'VALIDATION_FAIL') {
            const passed = eventType === 'VALIDATION_PASS';
            const entry = pendingValidation || {
                id: `val_${validationRules.length + 1}`,
                name: (parts[0] || 'Validation Rule').trim(),
                formula: '',
                lineNumber
            };
            entry.passed = passed;
            entry.status = passed ? 'PASS' : 'FAIL';
            entry.badgeClass = passed ? 'type-badge good' : 'type-badge error';
            validationRules.push(entry);
            executionSteps.push({
                id: `step_${executionSteps.length + 1}`,
                kind: 'Validation',
                badgeClass: passed ? 'type-badge good' : 'type-badge error',
                name: entry.name,
                detail: `${entry.status}${entry.formula ? ' — ' + entry.formula : ''}`,
                durationMs: 0,
                lineNumber
            });
            pendingValidation = null;
        } else if (eventType === 'WF_CRITERIA_BEGIN' || eventType === 'WF_RULE_EVAL_BEGIN') {
            const wfName = (parts[1] || parts[0] || 'Workflow Rule').trim();
            workflowActions.push({
                id: `wf_${workflowActions.length + 1}`,
                kind: eventType === 'WF_RULE_EVAL_BEGIN' ? 'Workflow Evaluation' : 'Workflow Rule',
                name: wfName,
                detail: rawPayload,
                lineNumber
            });
            executionSteps.push({
                id: `step_${executionSteps.length + 1}`,
                kind: 'Workflow',
                badgeClass: 'type-badge',
                name: wfName,
                detail: eventType === 'WF_RULE_EVAL_BEGIN' ? 'Rule Evaluation' : 'Criteria Evaluation',
                durationMs: 0,
                lineNumber
            });
        } else if (eventType === 'WF_FIELD_UPDATE') {
            // Format: WF_FIELD_UPDATE|[Object: id]|Field:ApiName|Value:val|Id:ruleId|Name:RuleName
            let fieldName = '';
            let newVal = '';
            let ruleName = 'Workflow Field Update';
            parts.forEach((p) => {
                const t = p.trim();
                if (t.startsWith('Field:')) fieldName = t.slice(6).trim();
                else if (t.startsWith('Value:')) newVal = t.slice(6).trim();
                else if (t.startsWith('Name:')) ruleName = t.slice(5).trim();
            });
            workflowActions.push({
                id: `wf_${workflowActions.length + 1}`,
                kind: 'Field Update',
                name: ruleName,
                detail: fieldName ? `${fieldName} = ${newVal}` : rawPayload,
                lineNumber
            });
            executionSteps.push({
                id: `step_${executionSteps.length + 1}`,
                kind: 'WF Update',
                badgeClass: 'type-badge warn',
                name: ruleName,
                detail: fieldName ? `${fieldName} -> ${newVal}` : rawPayload,
                durationMs: 0,
                lineNumber
            });
            if (fieldName) {
                addFieldAttribution(fieldAttributions, fieldName, {
                    sourceType: 'Workflow',
                    sourceName: ruleName,
                    value: newVal,
                    lineNumber
                });
            }
            const wfObjMatch = /^\[([^:\]]+):\s*([a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?)\]/.exec((parts[0] || '').trim());
            if (wfObjMatch && (!targetObjLower || wfObjMatch[1].trim().toLowerCase() !== targetObjLower)) {
                const wfObj = wfObjMatch[1].trim();
                const wfId = wfObjMatch[2].trim();
                const key = `${wfId}:Updated`;
                if (!seenLogRelKeys.has(key)) {
                    seenLogRelKeys.add(key);
                    logRelatedRecords.push({
                        objectApiName: wfObj,
                        recordId: wfId,
                        displayName: wfId,
                        action: 'Updated',
                        isNewRecord: false,
                        source: `Workflow: ${ruleName}`,
                        changedFields: fieldName
                            ? [{ apiName: fieldName, label: fieldName, beforeValue: null, afterValue: newVal }]
                            : [],
                        populatedFields: []
                    });
                }
            }
        } else if (eventType === 'VARIABLE_ASSIGNMENT') {
            // Format: VARIABLE_ASSIGNMENT|[line]|varName|val|heap
            const varName = (parts[1] || '').trim();
            const val = (parts[2] || '').trim();
            if (varName.includes('.') && !varName.startsWith('this.') && triggerStack.length > 0) {
                const activeTrig = triggerStack[triggerStack.length - 1];
                addFieldAttribution(fieldAttributions, varName, {
                    sourceType: 'Apex',
                    sourceName: activeTrig.name,
                    value: val,
                    lineNumber
                });
            }
        } else if (eventType === 'DML_BEGIN') {
            const meta = parseDmlTokens(parts);
            const activeUnit =
                codeUnitStack.length > 0
                    ? codeUnitStack[codeUnitStack.length - 1].name
                    : flowStack.length > 0
                      ? flowStack[flowStack.length - 1].name
                      : 'Transaction';
            const isOtherObject = Boolean(
                meta.sobjectType && targetObjLower && meta.sobjectType.toLowerCase() !== targetObjLower
            );
            const dmlEntry = {
                id: `dml_${cascadingDml.length + 1}`,
                op: meta.op || 'DML',
                sobjectType: meta.sobjectType || '(unknown)',
                rows: meta.rows ?? 0,
                triggeredBy: activeUnit,
                isOtherObject,
                startNs: timestampNs,
                durationMs: 0,
                lineNumber
            };
            cascadingDml.push(dmlEntry);
            dmlStack.push(dmlEntry);
            if (triggerStack.length > 0) {
                triggerStack[triggerStack.length - 1].dmlCount++;
            }
        } else if (eventType === 'DML_END') {
            if (dmlStack.length > 0) {
                const poppedDml = dmlStack.pop();
                poppedDml.durationMs = Math.max(0, Math.round(((timestampNs - poppedDml.startNs) / 1e6) * 100) / 100);
            }
        } else if (eventType === 'SOQL_EXECUTE_BEGIN') {
            const query = normalizeQuery(parts.slice(2).join('|') || parts[parts.length - 1] || '');
            if (query) {
                queryCounts.set(query, (queryCounts.get(query) || 0) + 1);
            }
            const soqlEntry = {
                id: `soql_${soqlQueries.length + 1}`,
                query,
                rows: 0,
                startNs: timestampNs,
                durationMs: 0,
                lineNumber
            };
            soqlQueries.push(soqlEntry);
            soqlStack.push(soqlEntry);
            if (triggerStack.length > 0) {
                triggerStack[triggerStack.length - 1].soqlCount++;
            }
        } else if (eventType === 'SOQL_EXECUTE_END') {
            if (soqlStack.length > 0) {
                const poppedSoql = soqlStack.pop();
                poppedSoql.durationMs = Math.max(0, Math.round(((timestampNs - poppedSoql.startNs) / 1e6) * 100) / 100);
                parts.forEach((p) => {
                    const t = p.trim();
                    if (t.startsWith('Rows:')) {
                        const r = Number(t.slice(5).trim());
                        if (!Number.isNaN(r)) poppedSoql.rows = r;
                    }
                });
            }
        } else if (eventType === 'USER_DEBUG') {
            const msgText = parts.slice(2).join('|').trim() || rawPayload;
            if (!msgText.startsWith('ORGCOCKPIT_SIM_')) {
                debugLines.push({
                    id: `dbg_${debugLines.length + 1}`,
                    level: (parts[1] || 'DEBUG').trim(),
                    message: msgText,
                    lineNumber
                });
            }
        } else if (eventType === 'EXCEPTION_THROWN' || eventType === 'FATAL_ERROR') {
            exceptions.push({
                id: `exc_${exceptions.length + 1}`,
                type: eventType,
                message: parts.slice(1).join('|').trim() || rawPayload,
                lineNumber
            });
        }
    }

    // Annotate duplicate SOQL queries
    let duplicateSoqlCount = 0;
    soqlQueries.forEach((sq) => {
        const cnt = queryCounts.get(sq.query) || 1;
        sq.executionCount = cnt;
        sq.isDuplicate = cnt > 1;
        if (cnt > 1) {
            duplicateSoqlCount++;
        }
    });

    const triggersCount = executionSteps.filter((s) => s.kind === 'Trigger').length;
    const flowsCount = executionSteps.filter((s) => s.kind === 'Flow').length;
    const validationPassCount = validationRules.filter((v) => v.passed).length;
    const validationFailCount = validationRules.filter((v) => !v.passed).length;
    const otherObjectDmlCount = cascadingDml.filter((d) => d.isOtherObject).length;

    // Build deduplicated relatedDmlTargets from cascadingDml
    const sameObjDmlCount = cascadingDml.filter(
        (d) => !d.isOtherObject && d.sobjectType && d.sobjectType.toLowerCase() === targetObjLower
    ).length;
    const targetsByObj = new Map();
    cascadingDml.forEach((d) => {
        if (!d.sobjectType || d.sobjectType === '(unknown)') return;
        const include = d.isOtherObject || (d.sobjectType.toLowerCase() === targetObjLower && sameObjDmlCount > 1);
        if (!include) return;
        const key = d.sobjectType.toLowerCase();
        if (!targetsByObj.has(key)) {
            targetsByObj.set(key, {
                objectApiName: d.sobjectType,
                operations: [],
                totalRows: 0,
                triggeredBy: []
            });
        }
        const t = targetsByObj.get(key);
        if (d.op && !t.operations.includes(d.op)) {
            t.operations.push(d.op);
        }
        t.totalRows += Number(d.rows || 0);
        if (d.triggeredBy && !t.triggeredBy.includes(d.triggeredBy)) {
            t.triggeredBy.push(d.triggeredBy);
        }
    });
    const relatedDmlTargets = Array.from(targetsByObj.values()).slice(0, 6);

    return {
        hasLog: true,
        matchedTxId,
        logLevels,
        lowWorkflowLevelHint,
        executionSteps,
        cascadingDml,
        validationRules,
        workflowActions,
        soqlQueries,
        debugLines,
        exceptions,
        fieldAttributions,
        logRelatedRecords,
        relatedDmlTargets,
        summary: {
            triggersCount,
            flowsCount,
            validationPassCount,
            validationFailCount,
            workflowCount: workflowActions.length,
            cascadingDmlCount: cascadingDml.length,
            otherObjectDmlCount,
            soqlCount: soqlQueries.length,
            duplicateSoqlCount,
            debugCount: debugLines.length,
            exceptionCount: exceptions.length
        }
    };
}
