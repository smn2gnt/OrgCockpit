/**
 * REST & Tooling API service for User Quick Search & Actions.
 * All requests run through the caller-provided `restRequest` bridge function.
 */

import {
    PORTAL_USER_TYPES,
    buildDebugLevelsQuery,
    buildOrgPermissionSetGroupsQuery,
    buildOrgPermissionSetsQuery,
    buildUserDetailQuery,
    buildUserLoginQuery,
    buildUserNetworkMembersQuery,
    buildUserPermSetAssignmentsQuery,
    buildUserSearchQuery,
    buildUserSoslSearchQuery,
    buildUserTraceFlagsQuery,
    canUseSoslSearch,
    escapeSoqlLiteral,
    formatTraceFlagSummary,
    isValidUserId,
    partitionPermissionSetAssignments,
    sortUserSearchResults,
    to18CharId
} from './userActionsHelper';

function extractRecords(response) {
    return (response && response.body && Array.isArray(response.body.records) && response.body.records) || [];
}

function extractSearchRecords(response) {
    const body = response && response.body;
    if (!body) return [];
    if (Array.isArray(body.searchRecords)) return body.searchRecords;
    if (Array.isArray(body.records)) return body.records;
    if (Array.isArray(body)) return body;
    return [];
}

function normalizeUserId(userId) {
    return to18CharId(userId) || String(userId || '').trim();
}

function mapUserSearchResults(records) {
    const withLogin = records.map((r) => ({
        id: to18CharId(r.Id) || r.Id,
        name: r.Name || r.Username || r.Id,
        alias: r.Alias || '',
        username: r.Username || '',
        email: r.Email || '',
        isActive: Boolean(r.IsActive),
        userType: r.UserType || 'Standard',
        profileName: (r.Profile && r.Profile.Name) || '',
        roleName: (r.UserRole && r.UserRole.Name) || '',
        lastLoginDate: r.LastLoginDate || ''
    }));
    return sortUserSearchResults(withLogin).map((item) => ({
        id: item.id,
        name: item.name,
        alias: item.alias,
        username: item.username,
        email: item.email,
        isActive: item.isActive,
        userType: item.userType,
        profileName: item.profileName,
        roleName: item.roleName
    }));
}

/**
 * Searches users by 005 ID or keyword + active/type filters.
 * Uses SOSL-first search for >=2 alphanumeric characters in big orgs,
 * falling back to SOQL contains for Profile/Role or substring matches.
 */
export async function searchUsers(restRequest, searchTerm = '', filters = {}) {
    const clean = String(searchTerm || '').trim();
    const { cancelKey, ...queryFilters } = filters || {};
    const requestOptions = cancelKey ? { cancelKey } : null;
    const runGet = (path) =>
        requestOptions ? restRequest(path, 'GET', null, 'json', requestOptions) : restRequest(path);

    if (isValidUserId(clean) || !clean) {
        const query = buildUserSearchQuery(clean, queryFilters);
        const res = await runGet(`/query/?q=${encodeURIComponent(query)}`);
        return mapUserSearchResults(extractRecords(res));
    }

    if (canUseSoslSearch(clean)) {
        try {
            const sosl = buildUserSoslSearchQuery(clean, queryFilters);
            const soslRes = await runGet(`/search/?q=${encodeURIComponent(sosl)}`);
            const soslRecords = extractSearchRecords(soslRes);
            if (soslRecords.length > 0) {
                return mapUserSearchResults(soslRecords);
            }
        } catch (err) {
            if (err && err.isAborted) {
                throw err;
            }
            // Fall through to SOQL contains search when SOSL errors or returns empty
        }
        const fallbackQuery = buildUserSearchQuery(clean, queryFilters);
        const fallbackRes = await runGet(`/query/?q=${encodeURIComponent(fallbackQuery)}`);
        return mapUserSearchResults(extractRecords(fallbackRes));
    }

    const prefixQuery = buildUserSearchQuery(clean, { ...queryFilters, matchMode: 'prefix' });
    const res = await runGet(`/query/?q=${encodeURIComponent(prefixQuery)}`);
    return mapUserSearchResults(extractRecords(res));
}

/**
 * Loads full User detail, UserLogin freeze status, active USER_DEBUG TraceFlags,
 * and Experience Cloud memberships (when applicable) in parallel.
 */
export async function loadUserContext(restRequest, userId, options = {}) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required.');
    }

    const { userHint = null, skipDebugModeField = false } = options || {};
    const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

    const userDetailPromise = (async () => {
        let user = null;
        let debugModeUnsupported = Boolean(skipDebugModeField);
        if (!skipDebugModeField) {
            try {
                const userRes = await restRequest(`/query/?q=${encodeURIComponent(buildUserDetailQuery(id18, true))}`);
                user = extractRecords(userRes)[0] || null;
                return { user, debugModeUnsupported };
            } catch (err) {
                const msg = (err && err.message) || '';
                if (!msg.includes('UserPreferencesUserDebugModePref') && !msg.includes('INVALID_FIELD')) {
                    throw err;
                }
                debugModeUnsupported = true;
            }
        }
        const fallbackRes = await restRequest(`/query/?q=${encodeURIComponent(buildUserDetailQuery(id18, false))}`);
        user = extractRecords(fallbackRes)[0] || null;
        return { user, debugModeUnsupported };
    })();

    const userLoginPromise = (async () => {
        try {
            const loginRes = await restRequest(`/query/?q=${encodeURIComponent(buildUserLoginQuery(id18))}`);
            return { userLogin: extractRecords(loginRes)[0] || null, freezeSupported: true };
        } catch {
            return { userLogin: null, freezeSupported: false };
        }
    })();

    const traceFlagPromise = (async () => {
        try {
            const tfRes = await restRequest(
                `/tooling/query/?q=${encodeURIComponent(buildUserTraceFlagsQuery(id18, nowIso))}`
            );
            return {
                traceFlagSummary: formatTraceFlagSummary(extractRecords(tfRes), Date.now()),
                traceFlagError: ''
            };
        } catch (err) {
            return {
                traceFlagSummary: formatTraceFlagSummary([]),
                traceFlagError: (err && err.message) || 'Could not query TraceFlag.'
            };
        }
    })();

    const queryNetworks = async () => {
        try {
            const netRes = await restRequest(`/query/?q=${encodeURIComponent(buildUserNetworkMembersQuery(id18))}`);
            return extractRecords(netRes)
                .filter((n) => n && n.NetworkId)
                .map((n) => ({
                    networkId: to18CharId(n.NetworkId) || n.NetworkId,
                    name: (n.Network && n.Network.Name) || n.NetworkId,
                    status: (n.Network && n.Network.Status) || ''
                }));
        } catch {
            return [];
        }
    };

    const hintedPortal = Boolean(userHint && PORTAL_USER_TYPES.has(userHint.userType));
    const earlyNetworksPromise = hintedPortal ? queryNetworks() : null;

    const [detailResult, loginResult, traceResult, earlyNetworks] = await Promise.all([
        userDetailPromise,
        userLoginPromise,
        traceFlagPromise,
        earlyNetworksPromise || Promise.resolve(null)
    ]);

    const { user, debugModeUnsupported } = detailResult;
    if (!user) {
        throw new Error('User record not found.');
    }

    let userNetworks = earlyNetworks;
    if (userNetworks === null) {
        const isPortalCandidate = Boolean(user.ContactId || PORTAL_USER_TYPES.has(user.UserType));
        userNetworks = isPortalCandidate ? await queryNetworks() : [];
    }

    return {
        user,
        userLogin: loginResult.userLogin,
        freezeSupported: loginResult.freezeSupported,
        traceFlagSummary: traceResult.traceFlagSummary,
        traceFlagError: traceResult.traceFlagError,
        userNetworks,
        debugModeUnsupported
    };
}

/**
 * Loads available Tooling API DebugLevel records.
 */
export async function loadDebugLevels(restRequest) {
    const res = await restRequest(`/tooling/query/?q=${encodeURIComponent(buildDebugLevelsQuery())}`);
    return extractRecords(res).map((r) => ({
        id: to18CharId(r.Id) || r.Id,
        developerName: r.DeveloperName || '',
        masterLabel: r.MasterLabel || r.DeveloperName || r.Id
    }));
}

/**
 * Resolves a DebugLevel ID, preferring an explicit ID or OrgCockpit_Debug,
 * and creating OrgCockpit_Debug when the org has no DebugLevel records.
 */
export async function resolveDebugLevelId(restRequest, preferredDebugLevelId = null) {
    if (preferredDebugLevelId) {
        return preferredDebugLevelId;
    }

    const query = 'SELECT Id, DeveloperName FROM DebugLevel LIMIT 10';
    const response = await restRequest(`/tooling/query/?q=${encodeURIComponent(query)}`);
    const records = extractRecords(response);
    if (records.length > 0) {
        const preferred = records.find((r) => r.DeveloperName === 'OrgCockpit_Debug');
        return (preferred && preferred.Id) || records[0].Id;
    }

    const created = await restRequest('/tooling/sobjects/DebugLevel', 'POST', {
        DeveloperName: 'OrgCockpit_Debug',
        MasterLabel: 'OrgCockpit Debug',
        ApexCode: 'FINEST',
        ApexProfiling: 'INFO',
        Callout: 'INFO',
        Database: 'INFO',
        System: 'DEBUG',
        Validation: 'INFO',
        Visualforce: 'INFO',
        Workflow: 'INFO'
    });
    return created && created.body && created.body.id;
}

/**
 * Enables or extends a USER_DEBUG TraceFlag for the target user (1 to 1440 minutes).
 */
export async function enableUserTraceFlag(restRequest, userId, options = {}) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required to enable TraceFlag.');
    }

    const rawDuration = Number(options && options.durationMinutes);
    const durationMinutes = Number.isFinite(rawDuration) ? Math.min(1440, Math.max(1, Math.round(rawDuration))) : 30;
    const requestedDebugLevelId = (options && options.debugLevelId) || null;

    const tfQuery =
        `SELECT Id, StartDate, ExpirationDate, DebugLevelId FROM TraceFlag WHERE TracedEntityId = '${escapeSoqlLiteral(id18)}' ` +
        `AND LogType = 'USER_DEBUG' ORDER BY ExpirationDate DESC LIMIT 5`;
    const tfRes = await restRequest(`/tooling/query/?q=${encodeURIComponent(tfQuery)}`);
    const serverDateMs = tfRes && tfRes.serverDate ? Date.parse(tfRes.serverDate) : NaN;
    const nowMs = Number.isFinite(serverDateMs) ? serverDateMs : Date.now();
    const now = new Date(nowMs);
    const exp = new Date(nowMs + durationMinutes * 60 * 1000);
    const startDate = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const expirationDate = exp.toISOString();

    const activeFlag =
        extractRecords(tfRes).find((rec) => {
            if (!rec || !rec.Id || !rec.ExpirationDate) return false;
            const expMs = Date.parse(rec.ExpirationDate);
            if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
            if (rec.StartDate) {
                const startMs = Date.parse(rec.StartDate);
                if (Number.isFinite(startMs) && startMs > nowMs + 5000) return false;
            }
            return true;
        }) || null;

    let activeUntil = exp;
    let resolvedDebugLevelId = requestedDebugLevelId || (activeFlag && activeFlag.DebugLevelId) || '';

    if (activeFlag) {
        const existingExpiration = new Date(activeFlag.ExpirationDate);
        const debugLevelChanged = Boolean(requestedDebugLevelId && requestedDebugLevelId !== activeFlag.DebugLevelId);
        if (existingExpiration >= exp && !debugLevelChanged) {
            activeUntil = existingExpiration;
        } else {
            const targetExp = existingExpiration >= exp ? existingExpiration : exp;
            activeUntil = targetExp;
            const patchBody = {
                StartDate: startDate,
                ExpirationDate: targetExp.toISOString()
            };
            if (debugLevelChanged) {
                patchBody.DebugLevelId = requestedDebugLevelId;
            }
            await restRequest(`/tooling/sobjects/TraceFlag/${encodeURIComponent(activeFlag.Id)}`, 'PATCH', patchBody);
        }
    } else {
        resolvedDebugLevelId = await resolveDebugLevelId(restRequest, requestedDebugLevelId);
        await restRequest('/tooling/sobjects/TraceFlag', 'POST', {
            TracedEntityId: id18,
            LogType: 'USER_DEBUG',
            DebugLevelId: resolvedDebugLevelId,
            StartDate: startDate,
            ExpirationDate: expirationDate
        });
    }

    let traceFlagSummary;
    try {
        const refreshed = await restRequest(
            `/tooling/query/?q=${encodeURIComponent(buildUserTraceFlagsQuery(id18, startDate))}`
        );
        const refreshedRecords = extractRecords(refreshed);
        if (refreshedRecords.length > 0) {
            traceFlagSummary = formatTraceFlagSummary(refreshedRecords, now.getTime());
        }
    } catch {
        // Fall back to computed summary when follow-up query fails
    }

    if (!traceFlagSummary) {
        traceFlagSummary = formatTraceFlagSummary(
            [
                {
                    Id: (activeFlag && activeFlag.Id) || 'active',
                    ExpirationDate: activeUntil.toISOString(),
                    DebugLevelId: resolvedDebugLevelId
                }
            ],
            now.getTime()
        );
    }

    return {
        activeUntil,
        traceFlagSummary
    };
}

/**
 * Deletes active USER_DEBUG TraceFlags for the target user.
 */
export async function disableUserTraceFlags(restRequest, userId) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required to disable TraceFlags.');
    }

    const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    const query =
        `SELECT Id FROM TraceFlag WHERE TracedEntityId = '${escapeSoqlLiteral(id18)}' ` +
        `AND LogType = 'USER_DEBUG' AND ExpirationDate > ${nowIso} LIMIT 25`;
    const res = await restRequest(`/tooling/query/?q=${encodeURIComponent(query)}`);
    const flags = extractRecords(res);

    const validFlags = flags.filter((flag) => flag && flag.Id);
    await Promise.all(
        validFlags.map((flag) => restRequest(`/tooling/sobjects/TraceFlag/${encodeURIComponent(flag.Id)}`, 'DELETE'))
    );

    return {
        deletedCount: validFlags.length,
        traceFlagSummary: formatTraceFlagSummary([])
    };
}

/**
 * Enables or disables Lightning Component Debug Mode for the target user.
 */
export async function setUserDebugMode(restRequest, userId, enabled) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required.');
    }
    await restRequest(`/sobjects/User/${encodeURIComponent(id18)}`, 'PATCH', {
        UserPreferencesUserDebugModePref: Boolean(enabled)
    });
}

/**
 * Triggers a Salesforce password reset email for the target user via REST DELETE.
 */
export async function resetUserPassword(restRequest, userId) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required.');
    }
    await restRequest(`/sobjects/User/${encodeURIComponent(id18)}/password`, 'DELETE');
}

/**
 * Freezes or unfreezes a user via UserLogin.IsFrozen.
 */
export async function setUserFrozen(restRequest, userLoginId, isFrozen) {
    if (!userLoginId) {
        throw new Error('UserLogin ID is required to freeze or unfreeze a user.');
    }
    await restRequest(`/sobjects/UserLogin/${encodeURIComponent(String(userLoginId).trim())}`, 'PATCH', {
        IsFrozen: Boolean(isFrozen)
    });
}

/**
 * Loads a user's assigned Permission Sets and Permission Set Groups.
 */
export async function loadUserPermissions(restRequest, userId) {
    const id18 = normalizeUserId(userId);
    if (!id18) {
        throw new Error('Valid User ID is required.');
    }
    const res = await restRequest(`/query/?q=${encodeURIComponent(buildUserPermSetAssignmentsQuery(id18))}`);
    return partitionPermissionSetAssignments(extractRecords(res));
}

/**
 * Loads assignable standalone Permission Sets in the org.
 */
export async function loadAvailablePermSets(restRequest) {
    const res = await restRequest(`/query/?q=${encodeURIComponent(buildOrgPermissionSetsQuery())}`);
    return extractRecords(res)
        .filter((r) => r && r.Id && r.Type !== 'Group')
        .map((r) => ({
            id: to18CharId(r.Id) || r.Id,
            name: r.Name || '',
            label: r.Label || r.Name || r.Id,
            description: r.Description || '',
            licenseName: (r.License && r.License.Name) || ''
        }));
}

/**
 * Loads assignable Permission Set Groups in the org.
 */
export async function loadAvailablePermSetGroups(restRequest) {
    const res = await restRequest(`/query/?q=${encodeURIComponent(buildOrgPermissionSetGroupsQuery())}`);
    return extractRecords(res)
        .filter((r) => r && r.Id)
        .map((r) => ({
            id: to18CharId(r.Id) || r.Id,
            developerName: r.DeveloperName || '',
            label: r.MasterLabel || r.DeveloperName || r.Id,
            description: r.Description || '',
            status: r.Status || ''
        }));
}

/**
 * Assigns a standalone Permission Set to a user.
 */
export async function assignPermissionSet(restRequest, userId, permissionSetId) {
    const id18 = normalizeUserId(userId);
    if (!id18 || !permissionSetId) {
        throw new Error('User ID and Permission Set ID are required.');
    }
    const res = await restRequest('/sobjects/PermissionSetAssignment', 'POST', {
        AssigneeId: id18,
        PermissionSetId: to18CharId(permissionSetId) || permissionSetId
    });
    return (res && res.body && res.body.id) || '';
}

/**
 * Assigns a Permission Set Group to a user.
 */
export async function assignPermissionSetGroup(restRequest, userId, permissionSetGroupId) {
    const id18 = normalizeUserId(userId);
    if (!id18 || !permissionSetGroupId) {
        throw new Error('User ID and Permission Set Group ID are required.');
    }
    const res = await restRequest('/sobjects/PermissionSetAssignment', 'POST', {
        AssigneeId: id18,
        PermissionSetGroupId: to18CharId(permissionSetGroupId) || permissionSetGroupId
    });
    return (res && res.body && res.body.id) || '';
}

/**
 * Removes a PermissionSetAssignment by ID.
 */
export async function removePermissionSetAssignment(restRequest, assignmentId) {
    if (!assignmentId) {
        throw new Error('PermissionSetAssignment ID is required.');
    }
    await restRequest(`/sobjects/PermissionSetAssignment/${encodeURIComponent(String(assignmentId).trim())}`, 'DELETE');
}
