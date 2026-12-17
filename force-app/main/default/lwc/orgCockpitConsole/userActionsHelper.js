import { formatDateTimeForDisplay } from 'c/orgCockpitService';

/**
 * Pure helper utilities for User Quick Search & Actions:
 * SOQL query builders, Enhanced Domain URL derivation, locale flag formatting,
 * LoginAs eligibility checks, Permission Set partitioning, and TraceFlag formatting.
 */

export const USER_SEARCH_FIELDS =
    'Id, Name, Alias, Username, Email, IsActive, UserType, ProfileId, Profile.Name, ' +
    'UserRoleId, UserRole.Name, LanguageLocaleKey, LocaleSidKey, LastLoginDate';

export const USER_DETAIL_COMMON_FIELDS =
    'Id, Name, FirstName, LastName, Alias, Username, Email, IsActive, UserType, ' +
    'ProfileId, Profile.Name, UserRoleId, UserRole.Name, LanguageLocaleKey, LocaleSidKey, ' +
    'TimeZoneSidKey, LastLoginDate, ContactId, Title, Department';

export const USER_DETAIL_FIELDS = `${USER_DETAIL_COMMON_FIELDS}, UserPreferencesUserDebugModePref`;
export const USER_DETAIL_FALLBACK_FIELDS = USER_DETAIL_COMMON_FIELDS;

export const PORTAL_USER_TYPES = new Set([
    'CustomerSuccess',
    'PowerCustomerSuccess',
    'PowerPartner',
    'CspLitePortal',
    'CSPLitePortal',
    'HighVolumePortal'
]);

export const NON_LOGINABLE_USER_TYPES = new Set([
    'Guest',
    'AutomatedProcess',
    'CloudIntegrationUser',
    'SelfService',
    'SfdcAdmin'
]);

const PORTAL_TYPES_SOQL_LIST =
    "'CustomerSuccess', 'PowerCustomerSuccess', 'PowerPartner', 'CspLitePortal', 'CSPLitePortal', 'HighVolumePortal'";

const SYSTEM_TYPES_SOQL_LIST = "'Guest', 'AutomatedProcess', 'CloudIntegrationUser', 'SelfService', 'CsnOnly'";

const LANGUAGE_TO_REGION = {
    ar: 'SA',
    bg: 'BG',
    ca: 'ES',
    cs: 'CZ',
    da: 'DK',
    de: 'DE',
    el: 'GR',
    en: 'US',
    es: 'ES',
    et: 'EE',
    eu: 'ES',
    fi: 'FI',
    fr: 'FR',
    ga: 'IE',
    he: 'IL',
    hi: 'IN',
    hr: 'HR',
    hu: 'HU',
    id: 'ID',
    in: 'ID',
    is: 'IS',
    it: 'IT',
    iw: 'IL',
    ja: 'JP',
    ko: 'KR',
    lt: 'LT',
    lv: 'LV',
    ms: 'MY',
    nb: 'NO',
    nl: 'NL',
    nn: 'NO',
    no: 'NO',
    pl: 'PL',
    pt: 'PT',
    ro: 'RO',
    ru: 'RU',
    sk: 'SK',
    sl: 'SI',
    sr: 'RS',
    sv: 'SE',
    ta: 'IN',
    th: 'TH',
    tl: 'PH',
    tr: 'TR',
    uk: 'UA',
    ur: 'PK',
    vi: 'VN',
    zh: 'CN'
};

/**
 * Escapes backslashes and single quotes for SOQL string literals.
 */
export function escapeSoqlLiteral(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/**
 * Escapes a string for use inside a SOQL LIKE '...' pattern.
 */
export function escapeSoqlLike(value) {
    return escapeSoqlLiteral(value).replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * Escapes SOSL reserved characters for use inside a FIND {...} query.
 */
export function escapeSoslTerm(value) {
    const trimmed = String(value || '')
        .trim()
        .replace(/^\*+|\*+$/g, '')
        .trim();
    if (!trimmed) return '';
    return trimmed.replace(/[?&|!{}[\]()^~*:\\"'+-]/g, '\\$&');
}

/**
 * Returns true when the search term is eligible for an indexed SOSL User search.
 */
export function canUseSoslSearch(searchTerm) {
    const clean = String(searchTerm || '').trim();
    if (!clean || isValidUserId(clean)) return false;
    return clean.replace(/[^a-zA-Z0-9]/g, '').length >= 2;
}

/**
 * Sorts normalized user search results by IsActive DESC, LastLoginDate DESC (nulls last), Name ASC.
 */
export function sortUserSearchResults(users = []) {
    return [...(Array.isArray(users) ? users : [])].sort((a, b) => {
        const aActive = Boolean(a && a.isActive);
        const bActive = Boolean(b && b.isActive);
        if (aActive !== bActive) return aActive ? -1 : 1;

        const aLogin = a && (a.lastLoginDate || a.LastLoginDate);
        const bLogin = b && (b.lastLoginDate || b.LastLoginDate);
        const aTime = aLogin ? Date.parse(aLogin) : NaN;
        const bTime = bLogin ? Date.parse(bLogin) : NaN;
        const aValid = Number.isFinite(aTime);
        const bValid = Number.isFinite(bTime);
        if (aValid !== bValid) return aValid ? -1 : 1;
        if (aValid && bValid && aTime !== bTime) return bTime - aTime;

        return String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
    });
}

/**
 * Validates whether a string is a 15 or 18-character Salesforce record ID.
 */
export function isValidSalesforceId(value) {
    if (!value || typeof value !== 'string') return false;
    return /^[a-zA-Z0-9]{15}([a-zA-Z0-9]{3})?$/.test(value.trim());
}

/**
 * Validates whether a string is a 15 or 18-character User ID (prefix 005).
 */
export function isValidUserId(value) {
    if (!isValidSalesforceId(value)) return false;
    return value.trim().startsWith('005');
}

/**
 * Converts a 15-character Salesforce ID to its case-safe 18-character equivalent.
 */
export function to18CharId(id) {
    if (!isValidSalesforceId(id)) return '';
    const clean = id.trim();
    if (clean.length === 18) return clean;
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
    let suffix = '';
    for (let i = 0; i < 3; i++) {
        let flags = 0;
        for (let j = 0; j < 5; j++) {
            const ch = clean.charAt(i * 5 + j);
            if (ch >= 'A' && ch <= 'Z') {
                flags += 1 << j;
            }
        }
        suffix += chars.charAt(flags);
    }
    return clean + suffix;
}

function buildUserFilterWhereClauses(activeFilter = 'active', userTypeFilter = 'all') {
    const whereClauses = [];
    if (activeFilter === 'active') {
        whereClauses.push('IsActive = true');
    } else if (activeFilter === 'inactive') {
        whereClauses.push('IsActive = false');
    }

    if (userTypeFilter === 'standard') {
        whereClauses.push("UserType = 'Standard'");
    } else if (userTypeFilter === 'portal') {
        whereClauses.push(`UserType IN (${PORTAL_TYPES_SOQL_LIST})`);
    } else if (userTypeFilter === 'system') {
        whereClauses.push(`UserType IN (${SYSTEM_TYPES_SOQL_LIST})`);
    }
    return whereClauses;
}

/**
 * Builds a SOSL query to search Users via Salesforce's search index.
 */
export function buildUserSoslSearchQuery(searchTerm = '', options = {}) {
    const { activeFilter = 'active', userTypeFilter = 'all', limit = 25 } = options || {};
    const parsedLimit = Number(limit);
    const safeLimit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, Math.floor(parsedLimit))) : 25;
    const escaped = escapeSoslTerm(searchTerm);
    const whereClauses = buildUserFilterWhereClauses(activeFilter, userTypeFilter);
    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    return `FIND {${escaped}*} IN ALL FIELDS RETURNING User(${USER_SEARCH_FIELDS}${whereSql} LIMIT ${safeLimit})`;
}

/**
 * Builds a SOQL query to search Users by 005 ID or keyword + active/type filters.
 */
export function buildUserSearchQuery(searchTerm = '', options = {}) {
    const { activeFilter = 'active', userTypeFilter = 'all', limit = 25, matchMode = 'contains' } = options || {};
    const parsedLimit = Number(limit);
    const safeLimit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, Math.floor(parsedLimit))) : 25;
    const clean = (searchTerm || '').trim();

    if (isValidUserId(clean)) {
        const id18 = to18CharId(clean);
        return `SELECT ${USER_SEARCH_FIELDS} FROM User WHERE Id = '${escapeSoqlLiteral(id18)}' LIMIT 1`;
    }

    const whereClauses = buildUserFilterWhereClauses(activeFilter, userTypeFilter);

    if (clean) {
        const likeTerm = escapeSoqlLike(clean);
        if (matchMode === 'prefix') {
            whereClauses.push(
                `(Name LIKE '${likeTerm}%' OR Username LIKE '${likeTerm}%' OR Alias LIKE '${likeTerm}%' OR Email LIKE '${likeTerm}%')`
            );
        } else {
            whereClauses.push(
                `(Name LIKE '%${likeTerm}%' OR Username LIKE '%${likeTerm}%' OR Alias LIKE '%${likeTerm}%' ` +
                    `OR Email LIKE '%${likeTerm}%' OR Profile.Name LIKE '%${likeTerm}%' OR UserRole.Name LIKE '%${likeTerm}%')`
            );
        }
    }

    const whereSql = whereClauses.length > 0 ? ` WHERE ${whereClauses.join(' AND ')}` : '';
    return `SELECT ${USER_SEARCH_FIELDS} FROM User${whereSql} ORDER BY LastModifiedDate DESC LIMIT ${safeLimit}`;
}

/**
 * Builds a SOQL query for full User details.
 */
export function buildUserDetailQuery(userId, includeDebugModePref = true) {
    const id18 = to18CharId(userId) || String(userId || '').trim();
    const fields = includeDebugModePref ? USER_DETAIL_FIELDS : USER_DETAIL_FALLBACK_FIELDS;
    return `SELECT ${fields} FROM User WHERE Id = '${escapeSoqlLiteral(id18)}' LIMIT 1`;
}

/**
 * Builds a SOQL query for UserLogin freeze/lock status.
 */
export function buildUserLoginQuery(userId) {
    const id18 = to18CharId(userId) || String(userId || '').trim();
    return `SELECT Id, UserId, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId = '${escapeSoqlLiteral(id18)}' LIMIT 1`;
}

/**
 * Builds a SOQL query for Experience Cloud Network memberships of a portal user.
 */
export function buildUserNetworkMembersQuery(userId) {
    const id18 = to18CharId(userId) || String(userId || '').trim();
    return `SELECT NetworkId, Network.Name, Network.Status FROM NetworkMember WHERE MemberId = '${escapeSoqlLiteral(id18)}' LIMIT 10`;
}

/**
 * Builds a Tooling API SOQL query for active USER_DEBUG TraceFlags on a user.
 */
export function buildUserTraceFlagsQuery(userId, nowIso) {
    const id18 = to18CharId(userId) || String(userId || '').trim();
    const safeIso = String(nowIso || new Date().toISOString()).replace(/\.\d{3}Z$/, 'Z');
    return (
        'SELECT Id, StartDate, ExpirationDate, DebugLevelId, DebugLevel.DeveloperName, DebugLevel.MasterLabel ' +
        `FROM TraceFlag WHERE TracedEntityId = '${escapeSoqlLiteral(id18)}' AND LogType = 'USER_DEBUG' ` +
        `AND ExpirationDate > ${safeIso} ORDER BY ExpirationDate DESC LIMIT 5`
    );
}

/**
 * Builds a Tooling API SOQL query for available DebugLevel records.
 */
export function buildDebugLevelsQuery() {
    return 'SELECT Id, DeveloperName, MasterLabel FROM DebugLevel ORDER BY MasterLabel ASC LIMIT 50';
}

/**
 * Builds a SOQL query for a user's assigned Permission Sets and Permission Set Groups.
 */
export function buildUserPermSetAssignmentsQuery(userId) {
    const id18 = to18CharId(userId) || String(userId || '').trim();
    return (
        'SELECT Id, PermissionSetId, PermissionSet.Name, PermissionSet.Label, PermissionSet.Description, ' +
        'PermissionSet.IsOwnedByProfile, PermissionSetGroupId, PermissionSetGroup.DeveloperName, ' +
        'PermissionSetGroup.MasterLabel, PermissionSetGroup.Status, ExpirationDate ' +
        `FROM PermissionSetAssignment WHERE AssigneeId = '${escapeSoqlLiteral(id18)}' ` +
        'AND PermissionSet.IsOwnedByProfile = false ORDER BY PermissionSet.Label ASC LIMIT 500'
    );
}

/**
 * Builds a SOQL query for assignable standalone Permission Sets in the org.
 */
export function buildOrgPermissionSetsQuery() {
    return (
        'SELECT Id, Name, Label, Description, Type, LicenseId, License.Name ' +
        'FROM PermissionSet WHERE IsOwnedByProfile = false AND PermissionSetGroupId = null ' +
        'ORDER BY Label ASC LIMIT 500'
    );
}

/**
 * Builds a SOQL query for assignable Permission Set Groups in the org.
 */
export function buildOrgPermissionSetGroupsQuery() {
    return 'SELECT Id, DeveloperName, MasterLabel, Description, Status FROM PermissionSetGroup ORDER BY MasterLabel ASC LIMIT 500';
}

function tryParseUrl(origin) {
    if (!origin || typeof origin !== 'string') return null;
    try {
        return new URL(origin);
    } catch {
        return null;
    }
}

function mapCurrentOriginToMyDomain(urlObj) {
    const host = urlObj.hostname.toLowerCase();
    const portSuffix = urlObj.port ? `:${urlObj.port}` : '';
    const proto = urlObj.protocol;

    if (
        host.endsWith('.my.salesforce.com') ||
        host.endsWith('.my.salesforce.mil') ||
        host.endsWith('.my.sfcrmproducts.cn')
    ) {
        return `${proto}//${host}${portSuffix}`;
    }
    if (host.endsWith('.lightning.force.com')) {
        return `${proto}//${host.replace(/\.lightning\.force\.com$/, '.my.salesforce.com')}${portSuffix}`;
    }
    if (host.endsWith('.my.salesforce-setup.com')) {
        return `${proto}//${host.replace(/\.my\.salesforce-setup\.com$/, '.my.salesforce.com')}${portSuffix}`;
    }
    if (host.endsWith('.salesforce-setup.com')) {
        return `${proto}//${host.replace(/\.salesforce-setup\.com$/, '.my.salesforce.com')}${portSuffix}`;
    }
    if (host.endsWith('.lightning.force.mil')) {
        return `${proto}//${host.replace(/\.lightning\.force\.mil$/, '.my.salesforce.mil')}${portSuffix}`;
    }
    if (host.endsWith('.lightning.crmforce.mil')) {
        return `${proto}//${host.replace(/\.lightning\.crmforce\.mil$/, '.my.salesforce.mil')}${portSuffix}`;
    }
    if (host.endsWith('.my.salesforce-setup.mil')) {
        return `${proto}//${host.replace(/\.my\.salesforce-setup\.mil$/, '.my.salesforce.mil')}${portSuffix}`;
    }
    if (host.endsWith('.salesforce-setup.mil')) {
        return `${proto}//${host.replace(/\.salesforce-setup\.mil$/, '.my.salesforce.mil')}${portSuffix}`;
    }
    if (host.endsWith('.lightning.sfcrmapps.cn')) {
        return `${proto}//${host.replace(/\.lightning\.sfcrmapps\.cn$/, '.my.sfcrmproducts.cn')}${portSuffix}`;
    }
    return '';
}

function mapVfOriginToMyDomain(urlObj) {
    const host = urlObj.hostname.toLowerCase();
    const portSuffix = urlObj.port ? `:${urlObj.port}` : '';
    const proto = urlObj.protocol;

    const vfMatch = host.match(/^(.+)--[^.-]+(\.(?:sandbox|scratch|develop|trailblaze))?\.vf\.force\.(com|mil)$/);
    if (vfMatch) {
        const prefix = vfMatch[1];
        const envSuffix = vfMatch[2] || '';
        const tld = vfMatch[3];
        return `${proto}//${prefix}${envSuffix}.my.salesforce.${tld}${portSuffix}`;
    }

    const legacyVfMatch = host.match(/^(.+)--[^.-]+\.visualforce\.com$/);
    if (legacyVfMatch) {
        return `${proto}//${legacyVfMatch[1]}.my.salesforce.com${portSuffix}`;
    }

    return '';
}

/**
 * Derives the org's My Domain origin (.my.salesforce.com / .mil / .sfcrmproducts.cn)
 * from the active Lightning/Setup origin or Visualforce bridge origin.
 */
export function deriveMyDomainOrigin(currentOrigin = '', vfOrigin = '') {
    const currentUrl = tryParseUrl(currentOrigin);
    if (currentUrl) {
        const mapped = mapCurrentOriginToMyDomain(currentUrl);
        if (mapped) return mapped;
    }

    const vfUrl = tryParseUrl(vfOrigin);
    if (vfUrl) {
        const mappedVf = mapVfOriginToMyDomain(vfUrl);
        if (mappedVf) return mappedVf;
    }

    return currentUrl ? currentUrl.origin : '';
}

/**
 * Builds direct Salesforce Setup & LoginAs URLs for a target user.
 */
export function buildUserUrls({ userId, profileId, roleId, orgId, currentOrigin, vfOrigin, networkId } = {}) {
    const cleanUserId = to18CharId(userId) || String(userId || '').trim();
    const cleanProfileId = to18CharId(profileId) || String(profileId || '').trim();
    const cleanRoleId = to18CharId(roleId) || String(roleId || '').trim();
    const cleanOrgId = String(orgId || '').trim();

    const detailsUrl = cleanUserId
        ? `/lightning/setup/ManageUsers/page?address=${encodeURIComponent(`/${cleanUserId}?noredirect=1&isUserEntityOverride=1`)}`
        : '';
    const profileUrl = cleanProfileId
        ? `/lightning/setup/EnhancedProfiles/page?address=${encodeURIComponent(`/${cleanProfileId}`)}`
        : '';
    const roleUrl = cleanRoleId ? `/lightning/setup/Roles/page?address=${encodeURIComponent(`/${cleanRoleId}`)}` : '';
    const permSetsHomeUrl = '/lightning/setup/PermSets/home';
    const permSetGroupsHomeUrl = '/lightning/setup/PermSetGroups/home';

    let loginAsUrl = '';
    if (cleanUserId && cleanOrgId) {
        const myDomain = deriveMyDomainOrigin(currentOrigin, vfOrigin);
        const prefix = myDomain || '';
        if (networkId) {
            loginAsUrl =
                `${prefix}/servlet/servlet.su?oid=${encodeURIComponent(cleanOrgId)}` +
                `&sunetworkid=${encodeURIComponent(String(networkId).trim())}` +
                `&sunetworkuserid=${encodeURIComponent(cleanUserId)}` +
                '&retURL=%2F';
        } else {
            loginAsUrl =
                `${prefix}/servlet/servlet.su?oid=${encodeURIComponent(cleanOrgId)}` +
                `&suorgadminid=${encodeURIComponent(cleanUserId)}` +
                '&retURL=%2F&targetURL=%2F';
        }
    }

    return {
        detailsUrl,
        profileUrl,
        roleUrl,
        permSetsHomeUrl,
        permSetGroupsHomeUrl,
        loginAsUrl
    };
}

/**
 * Converts a Salesforce locale or language key (e.g. 'en_US', 'en_AU', 'ja')
 * into a regional indicator flag emoji and normalized code.
 */
export function localeToFlag(localeCode) {
    const code = localeCode ? String(localeCode).trim() : '';
    if (!code) {
        return { flag: '—', code: '' };
    }

    const parts = code.split(/[_-]/).filter(Boolean);
    let region = '';
    if (parts.length >= 2 && /^[a-zA-Z]{2}$/.test(parts[1])) {
        region = parts[1].toUpperCase();
    } else if (parts.length >= 1) {
        const lang = parts[0].toLowerCase();
        region = LANGUAGE_TO_REGION[lang] || (/^[a-zA-Z]{2}$/.test(parts[0]) ? parts[0].toUpperCase() : '');
    }

    if (/^[A-Z]{2}$/.test(region)) {
        const first = 0x1f1e6 + (region.charCodeAt(0) - 65);
        const second = 0x1f1e6 + (region.charCodeAt(1) - 65);
        return {
            flag: String.fromCodePoint(first, second),
            code
        };
    }

    return { flag: code, code };
}

/**
 * Determines whether LoginAs is eligible for the selected user and returns a disabled reason if not.
 */
export function evaluateLoginAsEligibility({ user, currentUserId, orgId, networks = [] } = {}) {
    if (!user || !user.Id) {
        return {
            canLoginAs: false,
            disabledReason: 'No user selected',
            isCurrentUser: false,
            isPortalUser: false,
            defaultNetworkId: ''
        };
    }

    const target18 = to18CharId(user.Id).toLowerCase();
    const current18 = to18CharId(currentUserId || '').toLowerCase();
    const isCurrentUser = Boolean(target18 && current18 && target18 === current18);
    const isPortalUser = Boolean(PORTAL_USER_TYPES.has(user.UserType) || user.ContactId);
    const activeNetworks = Array.isArray(networks) ? networks : [];
    const defaultNetworkId = activeNetworks.length > 0 ? activeNetworks[0].networkId || '' : '';

    if (!orgId) {
        return {
            canLoginAs: false,
            disabledReason: 'Org ID unavailable (bridge is not connected)',
            isCurrentUser,
            isPortalUser,
            defaultNetworkId
        };
    }
    if (isCurrentUser) {
        return {
            canLoginAs: false,
            disabledReason: 'Cannot Login As your own current user',
            isCurrentUser,
            isPortalUser,
            defaultNetworkId
        };
    }
    if (!user.IsActive) {
        return {
            canLoginAs: false,
            disabledReason: 'Cannot Login As an inactive user',
            isCurrentUser,
            isPortalUser,
            defaultNetworkId
        };
    }
    if (NON_LOGINABLE_USER_TYPES.has(user.UserType)) {
        return {
            canLoginAs: false,
            disabledReason: `Login As is not supported for ${user.UserType} users`,
            isCurrentUser,
            isPortalUser,
            defaultNetworkId
        };
    }
    if (isPortalUser && activeNetworks.length === 0) {
        return {
            canLoginAs: false,
            disabledReason: 'No Experience Cloud site membership found for this portal user',
            isCurrentUser,
            isPortalUser,
            defaultNetworkId: ''
        };
    }

    return {
        canLoginAs: true,
        disabledReason: '',
        isCurrentUser,
        isPortalUser,
        defaultNetworkId
    };
}

/**
 * Splits PermissionSetAssignment SOQL records into standalone Permission Sets and Permission Set Groups.
 */
export function partitionPermissionSetAssignments(records = []) {
    const permSets = [];
    const permSetGroups = [];
    const seenIds = new Set();

    if (!Array.isArray(records)) {
        return { permSets, permSetGroups };
    }

    for (const rec of records) {
        if (!rec || !rec.Id || seenIds.has(rec.Id)) continue;
        if (rec.PermissionSet && rec.PermissionSet.IsOwnedByProfile === true) continue;
        seenIds.add(rec.Id);

        const expirationDate = rec.ExpirationDate ? String(rec.ExpirationDate) : '';
        if (rec.PermissionSetGroupId) {
            const psg = rec.PermissionSetGroup || {};
            const groupId = to18CharId(rec.PermissionSetGroupId) || rec.PermissionSetGroupId;
            permSetGroups.push({
                assignmentId: rec.Id,
                targetId: groupId,
                label:
                    psg.MasterLabel || psg.DeveloperName || (rec.PermissionSet && rec.PermissionSet.Label) || groupId,
                apiName: psg.DeveloperName || (rec.PermissionSet && rec.PermissionSet.Name) || '',
                description: (rec.PermissionSet && rec.PermissionSet.Description) || '',
                status: psg.Status || '',
                expirationDate,
                setupUrl: `/lightning/setup/PermSetGroups/page?address=${encodeURIComponent(`/${groupId}`)}`
            });
        } else if (rec.PermissionSetId) {
            const ps = rec.PermissionSet || {};
            const psId = to18CharId(rec.PermissionSetId) || rec.PermissionSetId;
            permSets.push({
                assignmentId: rec.Id,
                targetId: psId,
                label: ps.Label || ps.Name || psId,
                apiName: ps.Name || '',
                description: ps.Description || '',
                status: '',
                expirationDate,
                setupUrl: `/lightning/setup/PermSets/page?address=${encodeURIComponent(`/${psId}`)}`
            });
        }
    }

    const byLabel = (a, b) => a.label.localeCompare(b.label);
    permSets.sort(byLabel);
    permSetGroups.sort(byLabel);

    return { permSets, permSetGroups };
}

/**
 * Summarizes active USER_DEBUG TraceFlag records relative to `nowMs`.
 */
export function formatTraceFlagSummary(records = [], nowMs = Date.now()) {
    const active = Array.isArray(records)
        ? records
              .filter((r) => r && r.ExpirationDate && new Date(r.ExpirationDate).getTime() > nowMs)
              .sort((a, b) => new Date(b.ExpirationDate).getTime() - new Date(a.ExpirationDate).getTime())
        : [];

    if (active.length === 0) {
        return {
            isActive: false,
            flagIds: [],
            activeFlagId: '',
            expirationDate: '',
            remainingMinutes: 0,
            remainingLabel: '',
            expiresAtLabel: '',
            debugLevelId: '',
            debugLevelName: ''
        };
    }

    const latest = active[0];
    const expMs = new Date(latest.ExpirationDate).getTime();
    const diffMs = Math.max(0, expMs - nowMs);
    const remainingMinutes = Math.max(1, Math.ceil(diffMs / 60000));
    const remainingLabel =
        remainingMinutes >= 60
            ? `${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m left`
            : `${remainingMinutes}m left`;

    let expiresAtLabel = '';
    try {
        expiresAtLabel = new Date(expMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
        expiresAtLabel = latest.ExpirationDate;
    }

    const dl = latest.DebugLevel || {};
    return {
        isActive: true,
        flagIds: active.map((r) => r.Id),
        activeFlagId: latest.Id,
        expirationDate: latest.ExpirationDate,
        remainingMinutes,
        remainingLabel,
        expiresAtLabel,
        debugLevelId: latest.DebugLevelId || '',
        debugLevelName: dl.MasterLabel || dl.DeveloperName || ''
    };
}

/**
 * Builds a complete, serializable view model for <c-sf-user-quick-actions>.
 */
export function buildSelectedUserViewModel({
    user,
    userLogin = null,
    freezeSupported = true,
    userNetworks = [],
    selectedNetworkId = '',
    traceFlagSummary = null,
    debugModeUnsupported = false,
    currentUserId = '',
    orgId = '',
    currentOrigin = '',
    vfOrigin = '',
    displayLocalTime = false
} = {}) {
    if (!user || !user.Id) return null;

    const id18 = to18CharId(user.Id) || user.Id;
    const networks = Array.isArray(userNetworks) ? userNetworks : [];
    const eligibility = evaluateLoginAsEligibility({ user, currentUserId, orgId, networks });
    const resolvedNetworkId =
        eligibility.isPortalUser && selectedNetworkId && networks.some((n) => n.networkId === selectedNetworkId)
            ? selectedNetworkId
            : eligibility.defaultNetworkId;

    const urls = buildUserUrls({
        userId: id18,
        profileId: user.ProfileId,
        roleId: user.UserRoleId,
        orgId,
        currentOrigin,
        vfOrigin,
        networkId: eligibility.isPortalUser ? resolvedNetworkId : ''
    });

    const lang = localeToFlag(user.LanguageLocaleKey);
    const loc = localeToFlag(user.LocaleSidKey);
    const languageTooltip =
        lang.code && loc.code
            ? `Language: ${lang.code} | Locale: ${loc.code}`
            : lang.code || loc.code || 'Language & Locale unavailable';

    let lastLoginLabel = 'Never';
    if (user.LastLoginDate) {
        lastLoginLabel = formatDateTimeForDisplay(user.LastLoginDate, displayLocalTime, {
            fallbackFormat: 'utc'
        });
    }

    const hasDebugModeField =
        !debugModeUnsupported && Object.prototype.hasOwnProperty.call(user, 'UserPreferencesUserDebugModePref');
    const debugModeEnabled = hasDebugModeField ? Boolean(user.UserPreferencesUserDebugModePref) : null;

    const isFrozen = Boolean(userLogin && userLogin.IsFrozen);
    const isPasswordLocked = Boolean(userLogin && userLogin.IsPasswordLocked);
    const userLoginId = (userLogin && userLogin.Id) || '';
    const canFreeze = Boolean(freezeSupported && userLoginId && !eligibility.isCurrentUser);
    let freezeDisabledReason = '';
    if (eligibility.isCurrentUser) {
        freezeDisabledReason = 'Cannot freeze your own current user';
    } else if (!freezeSupported || !userLoginId) {
        freezeDisabledReason = 'UserLogin unavailable (requires Manage Users permission)';
    }

    return {
        id: id18,
        name: user.Name || user.Username || id18,
        alias: user.Alias || '',
        username: user.Username || '',
        email: user.Email || '',
        title: user.Title || '',
        department: user.Department || '',
        isActive: Boolean(user.IsActive),
        userType: user.UserType || 'Standard',
        profileId: user.ProfileId ? to18CharId(user.ProfileId) || user.ProfileId : '',
        profileName: (user.Profile && user.Profile.Name) || '',
        roleId: user.UserRoleId ? to18CharId(user.UserRoleId) || user.UserRoleId : '',
        roleName: (user.UserRole && user.UserRole.Name) || '',
        languageCode: lang.code,
        localeCode: loc.code,
        languageFlag: lang.flag,
        localeFlag: loc.flag,
        languageTooltip,
        timeZone: user.TimeZoneSidKey || '',
        lastLoginLabel,
        debugModeEnabled,
        isCurrentUser: eligibility.isCurrentUser,
        isFrozen,
        isPasswordLocked,
        userLoginId,
        canFreeze,
        freezeDisabledReason,
        urls,
        loginAs: eligibility,
        networks: networks.map((n) => ({
            ...n,
            selected: n.networkId === resolvedNetworkId
        })),
        selectedNetworkId: resolvedNetworkId,
        traceFlag: traceFlagSummary || formatTraceFlagSummary([])
    };
}
