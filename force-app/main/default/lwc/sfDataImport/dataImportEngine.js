import { UPSERT_ID_FIELD, buildBulkCsvFromPreparedRows, parseDelimitedText } from './dataImportParser';

export function formatSaveErrors(errors) {
    if (!Array.isArray(errors) || errors.length === 0) return '';
    return errors
        .map((err) => {
            if (!err) return 'Unknown error';
            const code = err.statusCode ? `[${err.statusCode}] ` : '';
            const msg = err.message || 'Save failed';
            const fields =
                Array.isArray(err.fields) && err.fields.length > 0 ? ` (Fields: ${err.fields.join(', ')})` : '';
            return `${code}${msg}${fields}`;
        })
        .join(' | ');
}

function resolveActionResultLabel(subAction, saveResult) {
    if (subAction === 'insert') return 'Created';
    if (subAction === 'update') return 'Updated';
    if (subAction === 'delete') return 'Deleted';
    if (subAction === 'upsert') {
        if (saveResult && saveResult.created === true) return 'Created';
        if (saveResult && saveResult.created === false) return 'Updated';
        return 'Upserted';
    }
    return 'Succeeded';
}

function summarizeResults(results, total) {
    let succeeded = 0;
    let failed = 0;
    let skipped = 0;
    results.forEach((item) => {
        if (!item) return;
        if (item.status === 'Succeeded') succeeded++;
        else if (item.status === 'Failed') failed++;
        else if (item.status === 'Skipped') skipped++;
    });
    return {
        processed: succeeded + failed,
        succeeded,
        failed,
        skipped,
        total
    };
}

export async function executeRestCollectionsImport({
    preparedRows,
    objectName,
    action,
    externalIdField,
    batchSize = 200,
    concurrency = 1,
    allOrNone = false,
    headers = null,
    restRequest,
    isStopRequested = () => false,
    onProgress
}) {
    const started = Date.now();
    const safeRows = Array.isArray(preparedRows) ? preparedRows : [];
    const total = safeRows.length;
    const clampedBatchSize = Math.min(200, Math.max(1, Number(batchSize) || 200));
    const clampedConcurrency = Math.min(6, Math.max(1, Number(concurrency) || 1));
    const results = new Array(total);
    const validRows = [];
    let succeededCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    const setResult = (idx, entry) => {
        const prev = results[idx];
        if (prev) {
            if (prev.status === 'Succeeded') succeededCount--;
            else if (prev.status === 'Failed') failedCount--;
            else if (prev.status === 'Skipped') skippedCount--;
        }
        results[idx] = entry;
        if (entry.status === 'Succeeded') succeededCount++;
        else if (entry.status === 'Failed') failedCount++;
        else if (entry.status === 'Skipped') skippedCount++;
    };

    const getSummary = () => ({
        processed: succeededCount + failedCount,
        succeeded: succeededCount,
        failed: failedCount,
        skipped: skippedCount,
        total
    });

    safeRows.forEach((row) => {
        if (row.validationError) {
            setResult(row.rowIndex, {
                rowNumber: row.rowNumber,
                status: 'Failed',
                actionResult: 'Validation Error',
                id: row.recordId || '',
                errors: row.validationError,
                sourceRow: row.sourceRow
            });
        } else {
            validRows.push(row);
        }
    });

    const emitProgress = () => {
        if (typeof onProgress === 'function') {
            const summary = getSummary();
            onProgress({
                ...summary,
                durationMs: Date.now() - started,
                results: results.filter(Boolean)
            });
        }
    };

    if (validRows.length === 0) {
        emitProgress();
        const summary = getSummary();
        return {
            ...summary,
            stopped: false,
            durationMs: Date.now() - started,
            results: results.filter(Boolean)
        };
    }

    emitProgress();

    const chunks = [];
    for (let i = 0; i < validRows.length; i += clampedBatchSize) {
        chunks.push(validRows.slice(i, i + clampedBatchSize));
    }

    const customHeaders = headers && typeof headers === 'object' && Object.keys(headers).length > 0 ? headers : null;
    const requestOptions = customHeaders ? { headers: customHeaders } : undefined;

    async function sendSubBatch(subAction, rowsChunk) {
        if (!rowsChunk || rowsChunk.length === 0) return;

        let path = '/composite/sobjects';
        let method = 'POST';
        let body = {
            allOrNone: Boolean(allOrNone),
            records: rowsChunk.map((r) => r.payload)
        };

        if (subAction === 'update') {
            method = 'PATCH';
        } else if (subAction === 'upsert') {
            path = `/composite/sobjects/${encodeURIComponent(objectName)}/${encodeURIComponent(externalIdField)}`;
            method = 'PATCH';
        } else if (subAction === 'delete') {
            const idsParam = rowsChunk.map((r) => encodeURIComponent(r.recordId)).join(',');
            path = `/composite/sobjects?ids=${idsParam}&allOrNone=${allOrNone ? 'true' : 'false'}`;
            method = 'DELETE';
            body = null;
        }

        let saveResults = null;
        let transportError = '';

        try {
            const response = await restRequest(path, method, body, 'json', requestOptions);
            if (Array.isArray(response?.body)) {
                saveResults = response.body;
            } else {
                transportError = 'Unexpected response format from Salesforce SObject Collections API.';
            }
        } catch (err) {
            if (Array.isArray(err?.body) && err.body.length > 0 && typeof err.body[0]?.success === 'boolean') {
                saveResults = err.body;
            } else {
                transportError = err && err.message ? err.message : String(err);
            }
        }

        if (saveResults) {
            rowsChunk.forEach((row, idx) => {
                const sr = saveResults[idx];
                if (sr && sr.success === true) {
                    setResult(row.rowIndex, {
                        rowNumber: row.rowNumber,
                        status: 'Succeeded',
                        actionResult: resolveActionResultLabel(subAction, sr),
                        id: sr.id || row.recordId || '',
                        errors: '',
                        sourceRow: row.sourceRow
                    });
                } else if (sr) {
                    setResult(row.rowIndex, {
                        rowNumber: row.rowNumber,
                        status: 'Failed',
                        actionResult: 'Failed',
                        id: sr.id || row.recordId || '',
                        errors: formatSaveErrors(sr.errors) || 'Record save failed',
                        sourceRow: row.sourceRow
                    });
                } else {
                    setResult(row.rowIndex, {
                        rowNumber: row.rowNumber,
                        status: 'Failed',
                        actionResult: 'Failed',
                        id: row.recordId || '',
                        errors: 'Missing SaveResult entry from Salesforce response',
                        sourceRow: row.sourceRow
                    });
                }
            });
        } else {
            rowsChunk.forEach((row) => {
                setResult(row.rowIndex, {
                    rowNumber: row.rowNumber,
                    status: 'Failed',
                    actionResult: 'Failed',
                    id: row.recordId || '',
                    errors: transportError || 'Batch request failed',
                    sourceRow: row.sourceRow
                });
            });
        }
    }

    let nextChunkIndex = 0;
    let stopped = false;

    async function runWorker() {
        while (true) {
            if (isStopRequested()) {
                stopped = true;
                break;
            }
            const chunkIdx = nextChunkIndex++;
            if (chunkIdx >= chunks.length) break;
            const chunk = chunks[chunkIdx];

            if (action === 'upsert' && externalIdField === UPSERT_ID_FIELD) {
                const updateSub = chunk.filter((r) => r.upsertMode === 'update');
                const insertSub = chunk.filter((r) => r.upsertMode !== 'update');
                // eslint-disable-next-line no-await-in-loop
                await sendSubBatch('update', updateSub);
                // eslint-disable-next-line no-await-in-loop
                await sendSubBatch('insert', insertSub);
            } else {
                // eslint-disable-next-line no-await-in-loop
                await sendSubBatch(action, chunk);
            }

            emitProgress();
        }
    }

    const workerCount = Math.min(clampedConcurrency, chunks.length);
    const workers = [];
    for (let w = 0; w < workerCount; w++) {
        workers.push(runWorker());
    }
    await Promise.all(workers);

    validRows.forEach((row) => {
        if (!results[row.rowIndex]) {
            setResult(row.rowIndex, {
                rowNumber: row.rowNumber,
                status: 'Skipped',
                actionResult: 'Skipped',
                id: row.recordId || '',
                errors: 'Stopped by user',
                sourceRow: row.sourceRow
            });
        }
    });

    emitProgress();
    const summary = getSummary();
    return {
        ...summary,
        stopped,
        durationMs: Date.now() - started,
        results: results.filter(Boolean)
    };
}

function stripBulkMetaFields(rowObj) {
    const out = {};
    Object.keys(rowObj || {}).forEach((k) => {
        if (k === 'sf__Id' || k === 'sf__Created' || k === 'sf__Error') return;
        out[k] = rowObj[k];
    });
    return out;
}

export async function executeBulkApi2Import({
    preparedRows,
    mappings,
    objectName,
    action,
    externalIdField,
    treatBlankAsNull = false,
    assignmentRuleId = '',
    restRequest,
    isStopRequested = () => false,
    onStatusUpdate,
    pollIntervalMs = 2000,
    sleep
}) {
    const started = Date.now();
    const safeRows = Array.isArray(preparedRows) ? preparedRows : [];
    const total = safeRows.length;
    const waitFn =
        typeof sleep === 'function'
            ? sleep
            : (ms) =>
                  new Promise((resolve) => {
                      // eslint-disable-next-line @lwc/lwc/no-async-operation
                      setTimeout(resolve, ms);
                  });

    const localFailedResults = [];
    const validRows = [];

    safeRows.forEach((row) => {
        if (row.validationError) {
            localFailedResults.push({
                rowNumber: row.rowNumber,
                status: 'Failed',
                actionResult: 'Validation Error',
                id: row.recordId || '',
                errors: row.validationError,
                sourceRow: row.sourceRow
            });
        } else {
            validRows.push(row);
        }
    });

    if (validRows.length === 0) {
        return {
            jobId: '',
            jobState: 'NotStarted',
            total,
            succeeded: 0,
            failed: localFailedResults.length,
            skipped: 0,
            stopped: false,
            durationMs: Date.now() - started,
            results: localFailedResults,
            jobErrorMessage: ''
        };
    }

    const csvPayload = buildBulkCsvFromPreparedRows({
        preparedRows: validRows,
        mappings,
        action,
        treatBlankAsNull
    });

    const payloadBytes =
        typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(csvPayload).length : csvPayload.length;
    if (payloadBytes > 100 * 1024 * 1024) {
        throw new Error('Bulk CSV payload exceeds Salesforce Bulk API 2.0 100 MB batch limit.');
    }

    const jobBody = {
        object: objectName,
        operation: action,
        contentType: 'CSV',
        lineEnding: 'LF'
    };
    if (action === 'upsert') {
        jobBody.externalIdFieldName = externalIdField;
    }
    if (assignmentRuleId) {
        jobBody.assignmentRuleId = assignmentRuleId;
    }

    const createRes = await restRequest('/jobs/ingest', 'POST', jobBody);
    const jobInfo = createRes?.body || {};
    const jobId = jobInfo.id;
    if (!jobId) {
        throw new Error('Bulk API 2.0 did not return a job ID.');
    }

    let jobState = jobInfo.state || 'Open';
    let numberRecordsProcessed = jobInfo.numberRecordsProcessed || 0;
    let numberRecordsFailed = jobInfo.numberRecordsFailed || 0;
    let jobErrorMessage = jobInfo.errorMessage || '';

    const emitStatus = () => {
        if (typeof onStatusUpdate === 'function') {
            onStatusUpdate({
                jobId,
                state: jobState,
                numberRecordsProcessed,
                numberRecordsFailed,
                errorMessage: jobErrorMessage
            });
        }
    };

    emitStatus();

    await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}/batches`, 'PUT', csvPayload, 'text', {
        headers: { 'Content-Type': 'text/csv' },
        timeoutMs: 120000
    });

    let stopped = false;
    let abortSent = false;

    if (isStopRequested()) {
        abortSent = true;
        stopped = true;
        const abortRes = await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}`, 'PATCH', {
            state: 'Aborted'
        });
        const abortInfo = abortRes?.body || {};
        jobState = abortInfo.state || 'Aborted';
        jobErrorMessage = abortInfo.errorMessage || jobErrorMessage;
        emitStatus();
    } else {
        const closeRes = await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}`, 'PATCH', {
            state: 'UploadComplete'
        });
        const closeInfo = closeRes?.body || {};
        jobState = closeInfo.state || 'UploadComplete';
        numberRecordsProcessed = closeInfo.numberRecordsProcessed ?? numberRecordsProcessed;
        numberRecordsFailed = closeInfo.numberRecordsFailed ?? numberRecordsFailed;
        jobErrorMessage = closeInfo.errorMessage || jobErrorMessage;
        emitStatus();
    }

    while (!['JobComplete', 'Failed', 'Aborted'].includes(jobState)) {
        if (isStopRequested() && !abortSent) {
            abortSent = true;
            stopped = true;
            try {
                // eslint-disable-next-line no-await-in-loop
                const abortRes = await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}`, 'PATCH', {
                    state: 'Aborted'
                });
                const abortInfo = abortRes?.body || {};
                jobState = abortInfo.state || jobState;
                jobErrorMessage = abortInfo.errorMessage || jobErrorMessage;
                emitStatus();
                if (['JobComplete', 'Failed', 'Aborted'].includes(jobState)) {
                    break;
                }
            } catch {
                // Continue polling until Salesforce reaches a terminal state
            }
        }
        // eslint-disable-next-line no-await-in-loop
        await waitFn(pollIntervalMs);
        // eslint-disable-next-line no-await-in-loop
        const pollRes = await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}`, 'GET');
        const info = pollRes?.body || {};
        jobState = info.state || jobState;
        numberRecordsProcessed = info.numberRecordsProcessed ?? numberRecordsProcessed;
        numberRecordsFailed = info.numberRecordsFailed ?? numberRecordsFailed;
        jobErrorMessage = info.errorMessage || jobErrorMessage;
        emitStatus();
    }

    const bulkResults = [];
    let nextResultRowNumber = 1;

    const fetchResultCsv = async (suffix) => {
        try {
            const res = await restRequest(`/jobs/ingest/${encodeURIComponent(jobId)}/${suffix}`, 'GET', null, 'text', {
                headers: { Accept: 'text/csv' },
                timeoutMs: 60000
            });
            const text = typeof res?.body === 'string' ? res.body : '';
            return parseDelimitedText(text, ',').rows;
        } catch {
            return [];
        }
    };

    const [successRows, failedRows, unprocessedRows] = await Promise.all([
        fetchResultCsv('successfulResults'),
        fetchResultCsv('failedResults'),
        jobState === 'Failed' || jobState === 'Aborted' ? fetchResultCsv('unprocessedrecords') : Promise.resolve([])
    ]);

    successRows.forEach((rec) => {
        const createdRaw = String(rec.sf__Created || '').toLowerCase();
        let actionResult = 'Succeeded';
        if (action === 'insert') actionResult = 'Created';
        else if (action === 'update') actionResult = 'Updated';
        else if (action === 'delete') actionResult = 'Deleted';
        else if (action === 'upsert') {
            actionResult = createdRaw === 'true' ? 'Created' : createdRaw === 'false' ? 'Updated' : 'Upserted';
        }
        bulkResults.push({
            rowNumber: nextResultRowNumber++,
            status: 'Succeeded',
            actionResult,
            id: rec.sf__Id || rec.Id || '',
            errors: '',
            sourceRow: stripBulkMetaFields(rec)
        });
    });

    failedRows.forEach((rec) => {
        bulkResults.push({
            rowNumber: nextResultRowNumber++,
            status: 'Failed',
            actionResult: 'Failed',
            id: rec.sf__Id || rec.Id || '',
            errors: rec.sf__Error || 'Failed in Bulk API 2.0',
            sourceRow: stripBulkMetaFields(rec)
        });
    });

    unprocessedRows.forEach((rec) => {
        bulkResults.push({
            rowNumber: nextResultRowNumber++,
            status: 'Skipped',
            actionResult: 'Unprocessed',
            id: rec.Id || '',
            errors: jobState === 'Aborted' ? 'Aborted before processing' : jobErrorMessage || 'Unprocessed by Bulk job',
            sourceRow: stripBulkMetaFields(rec)
        });
    });

    if (bulkResults.length === 0 && validRows.length > 0 && (jobState === 'Failed' || jobState === 'Aborted')) {
        const isAborted = jobState === 'Aborted';
        validRows.forEach((row) => {
            bulkResults.push({
                rowNumber: row.rowNumber,
                status: isAborted ? 'Skipped' : 'Failed',
                actionResult: isAborted ? 'Aborted' : 'Job Failed',
                id: row.recordId || '',
                errors: jobErrorMessage || (isAborted ? 'Bulk job aborted' : 'Bulk API 2.0 job failed'),
                sourceRow: row.sourceRow
            });
        });
    }

    const combinedResults = [...localFailedResults, ...bulkResults];
    const summary = summarizeResults(combinedResults, total);

    return {
        jobId,
        jobState,
        total,
        succeeded: summary.succeeded,
        failed: summary.failed,
        skipped: summary.skipped,
        stopped,
        durationMs: Date.now() - started,
        results: combinedResults,
        jobErrorMessage
    };
}
