import { to18CharId } from 'c/orgCockpitService';
import { enrichSimulationDiffsWithLogAttribution, parseSimulationResponse } from './simulationHelper';
import { analyzeSimulationLog } from './simulationLogAnalyzer';

const SIM_DEBUG_LEVEL_NAME = 'OrgCockpit_Sim_Debug';

function extractRecords(response) {
    return (response && response.body && Array.isArray(response.body.records) && response.body.records) || [];
}

function escapeSoql(val) {
    return String(val || '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'");
}

function delayMs(ms) {
    return new Promise((resolve) => {
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        setTimeout(resolve, ms);
    });
}

async function resolveOrCreateSimDebugLevelId(restRequestFn) {
    const query =
        "SELECT Id, DeveloperName FROM DebugLevel WHERE DeveloperName IN ('OrgCockpit_Sim_Debug', 'OrgCockpit_Debug') LIMIT 5";
    const res = await restRequestFn(`/tooling/query/?q=${encodeURIComponent(query)}`);
    const recs = extractRecords(res);
    const exact = recs.find((r) => r.DeveloperName === SIM_DEBUG_LEVEL_NAME);
    if (exact && exact.Id) return exact.Id;

    try {
        const created = await restRequestFn('/tooling/sobjects/DebugLevel', 'POST', {
            DeveloperName: SIM_DEBUG_LEVEL_NAME,
            MasterLabel: 'OrgCockpit Simulation Debug',
            ApexCode: 'FINEST',
            ApexProfiling: 'INFO',
            Callout: 'INFO',
            Database: 'INFO',
            System: 'DEBUG',
            Validation: 'INFO',
            Visualforce: 'NONE',
            Workflow: 'FINER'
        });
        if (created && created.body && created.body.id) {
            return created.body.id;
        }
    } catch {
        // Fall back to existing DebugLevel if creation failed
    }

    if (recs.length > 0 && recs[0].Id) {
        return recs[0].Id;
    }
    const anyRes = await restRequestFn('/tooling/query/?q=' + encodeURIComponent('SELECT Id FROM DebugLevel LIMIT 1'));
    const anyRecs = extractRecords(anyRes);
    return anyRecs[0] ? anyRecs[0].Id : '';
}

async function ensureTemporaryTraceFlag(restRequestFn, userId) {
    const id18 = to18CharId(userId);
    if (!id18) return { createdTraceFlagId: '', warning: '' };

    const now = new Date();
    const nowIso = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const tfQuery =
        `SELECT Id, ExpirationDate FROM TraceFlag WHERE TracedEntityId = '${escapeSoql(id18)}' ` +
        `AND LogType = 'USER_DEBUG' AND (StartDate = NULL OR StartDate <= ${nowIso}) ` +
        `AND ExpirationDate > ${nowIso} ORDER BY ExpirationDate DESC LIMIT 1`;

    const existingRes = await restRequestFn(`/tooling/query/?q=${encodeURIComponent(tfQuery)}`);
    const existing = extractRecords(existingRes);
    if (existing.length > 0 && existing[0].Id) {
        return { createdTraceFlagId: '', warning: '' };
    }

    const debugLevelId = await resolveOrCreateSimDebugLevelId(restRequestFn);
    if (!debugLevelId) {
        return {
            createdTraceFlagId: '',
            warning: 'No DebugLevel available; ran Savepoint simulation without debug log capture.'
        };
    }

    const exp = new Date(now.getTime() + 5 * 60 * 1000);
    const created = await restRequestFn('/tooling/sobjects/TraceFlag', 'POST', {
        TracedEntityId: id18,
        LogType: 'USER_DEBUG',
        DebugLevelId: debugLevelId,
        StartDate: nowIso,
        ExpirationDate: exp.toISOString()
    });
    return {
        createdTraceFlagId: (created && created.body && created.body.id) || '',
        warning: ''
    };
}

async function fetchCorrelatedApexLog(restRequestFn, userId, preRunIso, txId) {
    const id18 = to18CharId(userId);
    if (!id18) return null;

    const query =
        `SELECT Id, StartTime, Operation, Status, LogLength, DurationMilliseconds ` +
        `FROM ApexLog WHERE LogUserId = '${escapeSoql(id18)}' AND StartTime >= ${preRunIso} ` +
        `ORDER BY StartTime DESC LIMIT 5`;

    const marker = `ORGCOCKPIT_SIM_BEGIN:${txId}`;
    const maxAttempts = 3;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
            // eslint-disable-next-line no-await-in-loop
            await delayMs(450);
        }
        // eslint-disable-next-line no-await-in-loop
        const listRes = await restRequestFn(`/tooling/query/?q=${encodeURIComponent(query)}`);
        const logs = extractRecords(listRes);
        if (!logs.length) continue;

        for (let i = 0; i < logs.length; i++) {
            const logRec = logs[i];
            if (!logRec || !logRec.Id) continue;
            // eslint-disable-next-line no-await-in-loop
            const bodyRes = await restRequestFn(
                `/tooling/sobjects/ApexLog/${encodeURIComponent(logRec.Id)}/Body`,
                'GET',
                null,
                'text'
            );
            const rawBody = (bodyRes && bodyRes.body) || '';
            if (rawBody && rawBody.includes(marker)) {
                return {
                    id: to18CharId(logRec.Id) || logRec.Id,
                    rawBody,
                    operation: logRec.Operation || 'Apex',
                    status: logRec.Status || 'Success',
                    logLength: Number(logRec.LogLength || rawBody.length || 0),
                    durationMs: Number(logRec.DurationMilliseconds || 0)
                };
            }
        }
    }
    return null;
}

export async function runSimulatedTransactionWithLog({
    simulateDmlFn,
    restRequestFn = null,
    userId = '',
    requestPayload = {},
    captureLog = true
} = {}) {
    if (typeof simulateDmlFn !== 'function') {
        throw new Error('simulateDmlFn is required.');
    }

    const txId =
        requestPayload && requestPayload.txId
            ? String(requestPayload.txId)
            : `SIM_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const payloadWithTx = {
        ...requestPayload,
        txId
    };

    const shouldCaptureLog = Boolean(captureLog && typeof restRequestFn === 'function' && to18CharId(userId));
    let createdTraceFlagId = '';
    let logCaptureWarning = '';
    let preRunIso = new Date(Date.now() - 5000).toISOString().replace(/\.\d{3}Z$/, 'Z');

    if (shouldCaptureLog) {
        try {
            const tfInfo = await ensureTemporaryTraceFlag(restRequestFn, userId);
            createdTraceFlagId = tfInfo.createdTraceFlagId || '';
            if (tfInfo.warning) {
                logCaptureWarning = tfInfo.warning;
            }
        } catch (err) {
            logCaptureWarning =
                'Could not enable temporary TraceFlag (' +
                ((err && err.message) || String(err)) +
                '); ran Savepoint simulation without log analysis.';
        }
        preRunIso = new Date(Date.now() - 5000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    }

    let simulationResult;
    let logAnalysis = null;
    let capturedLog = null;

    try {
        const rawSim = await simulateDmlFn({ requestJson: JSON.stringify(payloadWithTx) });
        simulationResult = parseSimulationResponse(rawSim);

        if (shouldCaptureLog && !logCaptureWarning) {
            try {
                capturedLog = await fetchCorrelatedApexLog(restRequestFn, userId, preRunIso, txId);
                if (capturedLog && capturedLog.rawBody) {
                    logAnalysis = analyzeSimulationLog(capturedLog.rawBody, {
                        txId,
                        objectApiName: simulationResult.objectApiName || payloadWithTx.objectApiName || ''
                    });
                    simulationResult = enrichSimulationDiffsWithLogAttribution(simulationResult, logAnalysis);
                } else {
                    logCaptureWarning =
                        'Savepoint simulation succeeded, but the matching ApexLog was not yet flushed by Salesforce.';
                }
            } catch (logErr) {
                logCaptureWarning =
                    'Simulation succeeded, but debug log retrieval failed: ' +
                    ((logErr && logErr.message) || String(logErr));
            }
        }
    } finally {
        if (createdTraceFlagId && typeof restRequestFn === 'function') {
            try {
                await restRequestFn(`/tooling/sobjects/TraceFlag/${encodeURIComponent(createdTraceFlagId)}`, 'DELETE');
            } catch {
                // Ignore cleanup error so simulation results are always returned
            }
        }
    }

    return {
        simulationResult,
        logAnalysis,
        capturedLog,
        logCaptureWarning
    };
}
