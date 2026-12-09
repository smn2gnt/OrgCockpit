import { escapeSoqlLiteral } from './userActionsHelper';

export const MAX_COMPOSITE_DELETE_BATCH_SIZE = 200;

function isEntityAlreadyDeletedError(errorsOrErr) {
    if (Array.isArray(errorsOrErr)) {
        return errorsOrErr.some(
            (e) =>
                e &&
                (e.statusCode === 'ENTITY_IS_DELETED' ||
                    e.errorCode === 'ENTITY_IS_DELETED' ||
                    e.statusCode === 'NOT_FOUND')
        );
    }
    if (errorsOrErr && typeof errorsOrErr === 'object') {
        if (errorsOrErr.status === 404) {
            return true;
        }
        const msg = String(errorsOrErr.message || '');
        if (msg.includes('ENTITY_IS_DELETED')) {
            return true;
        }
        if (Array.isArray(errorsOrErr.body)) {
            return isEntityAlreadyDeletedError(errorsOrErr.body);
        }
    }
    return false;
}

function formatDeleteErrors(errors) {
    if (!Array.isArray(errors) || errors.length === 0) {
        return 'Delete failed';
    }
    return errors
        .map((e) => {
            if (!e) return 'Delete failed';
            const code = e.statusCode || e.errorCode || '';
            const msg = e.message || 'Delete failed';
            return code ? `${code}: ${msg}` : msg;
        })
        .join(' | ');
}

/**
 * Query all matching ApexLog IDs across the org (following nextRecordsUrl pagination).
 */
export async function fetchAllApexLogIds(restRequest, { userId = '', maxPages = 50 } = {}) {
    if (typeof restRequest !== 'function') {
        throw new Error('REST bridge is not ready.');
    }
    const whereClause = userId ? ` WHERE LogUserId = '${escapeSoqlLiteral(userId)}'` : '';
    const soql = `SELECT Id FROM ApexLog${whereClause} ORDER BY StartTime DESC`;
    let nextPath = `/tooling/query/?q=${encodeURIComponent(soql)}`;
    const seen = new Set();
    const ids = [];
    let pages = 0;

    while (nextPath && pages < maxPages) {
        pages++;
        // eslint-disable-next-line no-await-in-loop
        const res = await restRequest(nextPath);
        const body = (res && res.body) || {};
        const records = Array.isArray(body.records) ? body.records : [];
        records.forEach((rec) => {
            const id = rec && rec.Id;
            if (id && !seen.has(id)) {
                seen.add(id);
                ids.push(id);
            }
        });
        nextPath = body.done === false && body.nextRecordsUrl ? body.nextRecordsUrl : '';
    }

    return ids;
}

/**
 * Delete ApexLog records in batches of up to 200 using SObject Collections DELETE,
 * with bounded-concurrency Tooling API single-record DELETE fallback.
 */
export async function deleteApexLogsInBatches(
    restRequest,
    logIds = [],
    { batchSize = MAX_COMPOSITE_DELETE_BATCH_SIZE, fallbackConcurrency = 5, onProgress } = {}
) {
    if (typeof restRequest !== 'function') {
        throw new Error('REST bridge is not ready.');
    }
    const ids = Array.from(new Set((Array.isArray(logIds) ? logIds : []).filter(Boolean)));
    if (ids.length === 0) {
        return { total: 0, deleted: 0, failed: 0, errors: [] };
    }

    const clampedBatchSize = Math.min(
        MAX_COMPOSITE_DELETE_BATCH_SIZE,
        Math.max(1, Number(batchSize) || MAX_COMPOSITE_DELETE_BATCH_SIZE)
    );
    const clampedConcurrency = Math.min(10, Math.max(1, Number(fallbackConcurrency) || 5));

    let deleted = 0;
    let failed = 0;
    const errors = [];

    const recordError = (msg) => {
        if (msg && errors.length < 10) {
            errors.push(msg);
        }
    };

    const parseBatchResults = (results) => {
        results.forEach((entry) => {
            if (entry && (entry.success === true || isEntityAlreadyDeletedError(entry.errors))) {
                deleted++;
            } else {
                failed++;
                recordError(formatDeleteErrors(entry && entry.errors));
            }
        });
    };

    const deleteSingleChunkFallback = async (chunk) => {
        let nextIndex = 0;
        const workerCount = Math.min(clampedConcurrency, chunk.length);
        const runWorker = async () => {
            while (true) {
                const idx = nextIndex++;
                if (idx >= chunk.length) break;
                const id = chunk[idx];
                try {
                    // eslint-disable-next-line no-await-in-loop
                    await restRequest(`/tooling/sobjects/ApexLog/${encodeURIComponent(id)}`, 'DELETE');
                    deleted++;
                } catch (singleErr) {
                    if (isEntityAlreadyDeletedError(singleErr)) {
                        deleted++;
                    } else {
                        failed++;
                        recordError((singleErr && singleErr.message) || `Failed to delete ${id}`);
                    }
                }
            }
        };
        const workers = [];
        for (let w = 0; w < workerCount; w++) {
            workers.push(runWorker());
        }
        await Promise.all(workers);
    };

    for (let i = 0; i < ids.length; i += clampedBatchSize) {
        const chunk = ids.slice(i, i + clampedBatchSize);
        const idsParam = chunk.map((id) => encodeURIComponent(id)).join(',');
        try {
            // eslint-disable-next-line no-await-in-loop
            const res = await restRequest(`/composite/sobjects?ids=${idsParam}&allOrNone=false`, 'DELETE');
            if (Array.isArray(res && res.body)) {
                parseBatchResults(res.body);
            } else {
                const unexpectedErr = new Error('Unexpected response format from SObject Collections DELETE');
                unexpectedErr.isUnexpectedFormat = true;
                throw unexpectedErr;
            }
        } catch (err) {
            if (Array.isArray(err && err.body) && err.body.length > 0 && typeof err.body[0]?.success === 'boolean') {
                parseBatchResults(err.body);
            } else {
                // eslint-disable-next-line no-await-in-loop
                await deleteSingleChunkFallback(chunk);
            }
        }

        if (typeof onProgress === 'function') {
            onProgress({
                processed: deleted + failed,
                deleted,
                failed,
                total: ids.length
            });
        }
    }

    return {
        total: ids.length,
        deleted,
        failed,
        errors
    };
}
