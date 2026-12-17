import { to18CharId } from 'c/orgCockpitService';
import {
    enrichSimulationDiffsWithLogAttribution,
    mergeRelatedRecords,
    parseSimulationResponse
} from './simulationHelper';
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

function resolveServerNowMs(respOrErr, fallbackMs = Date.now()) {
    const raw = respOrErr && respOrErr.serverDate;
    if (raw) {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }
    return fallbackMs;
}

function toApexIsoNoMs(ms) {
    return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function ensureTemporaryTraceFlag(restRequestFn, userId) {
    const id18 = to18CharId(userId);
    if (!id18) return { createdTraceFlagId: '', warning: '', serverNowMs: Date.now() };

    const tfQuery =
        `SELECT Id, StartDate, ExpirationDate FROM TraceFlag WHERE TracedEntityId = '${escapeSoql(id18)}' ` +
        `AND LogType = 'USER_DEBUG' ORDER BY ExpirationDate DESC LIMIT 5`;

    const existingRes = await restRequestFn(`/tooling/query/?q=${encodeURIComponent(tfQuery)}`);
    let serverNowMs = resolveServerNowMs(existingRes, Date.now());
    const existing = extractRecords(existingRes);
    const activeExisting = existing.find((rec) => {
        if (!rec || !rec.Id) return false;
        if (rec.ExpirationDate) {
            const expMs = Date.parse(rec.ExpirationDate);
            if (!Number.isFinite(expMs) || expMs <= serverNowMs + 15000) return false;
        }
        if (rec.StartDate) {
            const startMs = Date.parse(rec.StartDate);
            if (Number.isFinite(startMs) && startMs > serverNowMs + 5000) return false;
        }
        return true;
    });
    if (activeExisting) {
        return { createdTraceFlagId: '', warning: '', serverNowMs };
    }

    const debugLevelId = await resolveOrCreateSimDebugLevelId(restRequestFn);
    if (!debugLevelId) {
        return {
            createdTraceFlagId: '',
            warning: 'No DebugLevel available; ran Savepoint simulation without debug log capture.',
            serverNowMs
        };
    }

    const createForBaseTime = async (baseMs) => {
        const startIso = toApexIsoNoMs(baseMs);
        const expIso = new Date(baseMs + 15 * 60 * 1000).toISOString();
        return restRequestFn('/tooling/sobjects/TraceFlag', 'POST', {
            TracedEntityId: id18,
            LogType: 'USER_DEBUG',
            DebugLevelId: debugLevelId,
            StartDate: startIso,
            ExpirationDate: expIso
        });
    };

    let created;
    try {
        created = await createForBaseTime(serverNowMs);
    } catch (postErr) {
        const msg = (postErr && postErr.message) || String(postErr);
        const retryMs = resolveServerNowMs(postErr, NaN);
        if (msg.includes('ExpirationDate') && Number.isFinite(retryMs)) {
            serverNowMs = retryMs;
            created = await createForBaseTime(serverNowMs);
        } else {
            throw postErr;
        }
    }

    return {
        createdTraceFlagId: (created && created.body && created.body.id) || '',
        warning: '',
        serverNowMs: resolveServerNowMs(created, serverNowMs)
    };
}

async function fetchCorrelatedApexLog(restRequestFn, userId, preRunIso, txId) {
    const id18 = to18CharId(userId);
    if (!id18) return null;

    const filteredQuery =
        `SELECT Id, StartTime, Operation, Status, LogLength, DurationMilliseconds ` +
        `FROM ApexLog WHERE LogUserId = '${escapeSoql(id18)}' AND StartTime >= ${preRunIso} ` +
        `ORDER BY StartTime DESC LIMIT 5`;
    const fallbackQuery =
        `SELECT Id, StartTime, Operation, Status, LogLength, DurationMilliseconds ` +
        `FROM ApexLog WHERE LogUserId = '${escapeSoql(id18)}' ` +
        `ORDER BY StartTime DESC LIMIT 5`;

    const marker = `ORGCOCKPIT_SIM_BEGIN:${txId}`;
    const maxAttempts = 3;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (attempt > 0) {
            // eslint-disable-next-line no-await-in-loop
            await delayMs(450);
        }
        const query = attempt === 0 ? filteredQuery : fallbackQuery;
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

export async function inspectRelatedRecordsInDryRun({
    simulateDmlFn,
    requestPayload = {},
    relatedDmlTargets = [],
    simulationResult = null,
    logAnalysis = null
} = {}) {
    if (typeof simulateDmlFn !== 'function' || !Array.isArray(relatedDmlTargets) || relatedDmlTargets.length === 0) {
        return simulationResult;
    }
    const targets = relatedDmlTargets.slice(0, 6).map((t) => ({
        objectApiName: t.objectApiName,
        operations: Array.isArray(t.operations) ? t.operations : []
    }));
    const pass2Raw = await simulateDmlFn({
        requestJson: JSON.stringify({
            ...requestPayload,
            relatedDmlTargets: targets
        })
    });
    const pass2Parsed = parseSimulationResponse(pass2Raw);
    const primaryIds = (simulationResult?.rows || []).map((r) => r.recordId).filter(Boolean);
    const mergedRelated = mergeRelatedRecords(
        simulationResult?.affectedRelatedRecords || [],
        pass2Parsed?.affectedRelatedRecords || [],
        logAnalysis,
        primaryIds
    );
    const base = simulationResult || pass2Parsed;
    return {
        ...base,
        affectedRelatedRecords: mergedRelated,
        summary: {
            ...(base.summary || {}),
            relatedRecordsAffected: mergedRelated.length
        }
    };
}

export async function runSimulatedTransactionWithLog({
    simulateDmlFn,
    restRequestFn = null,
    userId = '',
    requestPayload = {},
    captureLog = true,
    isProduction = false,
    autoInspectRelated = true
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
    let serverNowMs = Date.now();
    let preRunIso = toApexIsoNoMs(serverNowMs - 30000);

    if (shouldCaptureLog) {
        try {
            const tfInfo = await ensureTemporaryTraceFlag(restRequestFn, userId);
            createdTraceFlagId = tfInfo.createdTraceFlagId || '';
            if (Number.isFinite(tfInfo.serverNowMs)) {
                serverNowMs = tfInfo.serverNowMs;
            }
            if (tfInfo.warning) {
                logCaptureWarning = tfInfo.warning;
            }
        } catch (err) {
            serverNowMs = resolveServerNowMs(err, serverNowMs);
            logCaptureWarning =
                'Could not enable temporary TraceFlag (' +
                ((err && err.message) || String(err)) +
                '); ran Savepoint simulation without log analysis.';
        }
        preRunIso = toApexIsoNoMs(serverNowMs - 30000);
    }

    let simulationResult;
    let logAnalysis = null;
    let capturedLog = null;
    let pendingRelatedTargets = [];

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

    const primaryIds = (simulationResult?.rows || []).map((r) => r.recordId).filter(Boolean);
    const detectedTargets = Array.isArray(logAnalysis?.relatedDmlTargets) ? logAnalysis.relatedDmlTargets : [];

    if (detectedTargets.length > 0) {
        if (!isProduction && autoInspectRelated) {
            try {
                simulationResult = await inspectRelatedRecordsInDryRun({
                    simulateDmlFn,
                    requestPayload,
                    relatedDmlTargets: detectedTargets,
                    simulationResult,
                    logAnalysis
                });
            } catch {
                pendingRelatedTargets = detectedTargets;
            }
        } else {
            pendingRelatedTargets = detectedTargets;
        }
    }

    // Merge any IDs already discovered directly in the log (triggers / workflow updates)
    const mergedWithLog = mergeRelatedRecords(
        simulationResult?.affectedRelatedRecords || [],
        logAnalysis?.logRelatedRecords || [],
        logAnalysis,
        primaryIds
    );
    simulationResult = {
        ...simulationResult,
        affectedRelatedRecords: mergedWithLog,
        summary: {
            ...(simulationResult?.summary || {}),
            relatedRecordsAffected: mergedWithLog.length
        }
    };

    return {
        simulationResult,
        logAnalysis,
        capturedLog,
        logCaptureWarning,
        pendingRelatedTargets
    };
}
