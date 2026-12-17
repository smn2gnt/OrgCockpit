import { LightningElement, api, track, wire } from 'lwc';
import { CurrentPageReference, NavigationMixin } from 'lightning/navigation';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { getObjectInfo, getPicklistValuesByRecordType } from 'lightning/uiObjectInfoApi';
import { getRecord } from 'lightning/uiRecordApi';
import { EnclosingUtilityId, getInfo, minimize, updatePanel, updateUtility } from 'lightning/platformUtilityBarApi';
import {
    EnclosingTabId,
    IsConsoleNavigation,
    getAllTabInfo,
    getFocusedTabInfo,
    openSubtab,
    openTab,
    refreshTab,
    setTabIcon,
    setTabLabel
} from 'lightning/platformWorkspaceApi';
import { extractConsoleRecordTabs, findMatchingConsoleTabIds } from './consoleTabsHelper';
import {
    EXCEPTION_LOG_POLL_INTERVAL_MS,
    computeUtilityBarAttrs,
    isUnhandledExceptionLog,
    upsertTelemetryAlert
} from './utilityTelemetry';
import USER_ID from '@salesforce/user/Id';
import PROFILE_NAME_FIELD from '@salesforce/schema/User.Profile.Name';
import USERNAME_FIELD from '@salesforce/schema/User.Username';
import HAS_DEV_TOOLS_PERM from '@salesforce/customPermission/OrgCockpit_Access';
import {
    BridgeClient,
    STANDARD_KEY_PREFIXES,
    copyTextToClipboard,
    downloadTextFile,
    formatDateTimeForDisplay,
    getLocalTimeZoneName,
    isSameRecord,
    isValidSalesforceId,
    resolveOrgEnvironment,
    to18CharId
} from 'c/orgCockpitService';
import {
    DEFAULT_PINNED_TOOL_IDS,
    VALID_TOOL_IDS,
    buildCommandPaletteTools,
    buildRailViewModel,
    getToolById,
    normalizePinnedToolIds
} from './toolRegistry';
import {
    DEFAULT_UTILITY_HEIGHT,
    DEFAULT_UTILITY_WIDTH,
    THEME_PREF_KEY,
    appendQueryParamsToUrl,
    broadcastActiveRecord,
    computeExpandedPanelDimensions,
    deleteWorkspaceHandoff,
    extractRecordIdFromPathname,
    generateHandoffToken,
    parseLiveRecordSyncEvent,
    readFollowActiveRecordPref,
    readLatestActiveRecord,
    readPinnedToolsPref,
    readRailCollapsedPref,
    readStoredSoqlQueries,
    readThemePref,
    readWorkspaceHandoff,
    saveWorkspaceHandoff,
    writeFollowActiveRecordPref,
    writePinnedToolsPref,
    writeRailCollapsedPref,
    writeThemePref
} from './workspaceHandoff';

const GLOBAL_SEARCH_SOBJECTS = [
    { name: 'Account', fields: ['Id', 'Name', 'Type'] },
    { name: 'Contact', fields: ['Id', 'Name', 'Email'] },
    { name: 'Opportunity', fields: ['Id', 'Name', 'StageName'] },
    { name: 'Case', fields: ['Id', 'CaseNumber', 'Subject'] },
    { name: 'Lead', fields: ['Id', 'Name', 'Company'] },
    { name: 'Campaign', fields: ['Id', 'Name', 'Status'] },
    { name: 'Contract', fields: ['Id', 'ContractNumber', 'Status'] },
    { name: 'Order', fields: ['Id', 'OrderNumber', 'Status'] },
    { name: 'Product2', fields: ['Id', 'Name', 'ProductCode'] },
    { name: 'Asset', fields: ['Id', 'Name', 'SerialNumber'] }
];
import {
    buildSelectedUserViewModel,
    buildUserUrls,
    escapeSoqlLiteral,
    evaluateLoginAsEligibility
} from './userActionsHelper';
import {
    assignPermissionSet,
    assignPermissionSetGroup,
    disableUserTraceFlags,
    enableUserTraceFlag,
    loadAvailablePermSetGroups,
    loadAvailablePermSets,
    loadDebugLevels,
    loadUserContext,
    loadUserPermissions,
    removePermissionSetAssignment,
    resetUserPassword,
    searchUsers,
    setUserDebugMode,
    setUserFrozen
} from './userActionsService';
import { deleteApexLogsInBatches, fetchAllApexLogIds } from './debugLogsService';

const LOCAL_TIME_PREF_KEY = 'orgcockpit.displayLocalTime';

function readLocalTimePref() {
    try {
        return window.localStorage && window.localStorage.getItem(LOCAL_TIME_PREF_KEY) === 'true';
    } catch {
        return false;
    }
}

function writeLocalTimePref(val) {
    try {
        if (window.localStorage) {
            window.localStorage.setItem(LOCAL_TIME_PREF_KEY, val ? 'true' : 'false');
        }
    } catch {
        // Ignore storage errors
    }
}

export default class OrgCockpitConsole extends NavigationMixin(LightningElement) {
    _recordId;
    @api
    get recordId() {
        return this._recordId;
    }
    set recordId(val) {
        const clean = val ? String(val).trim() : '';
        if (clean && clean !== this._recordId && isValidSalesforceId(clean)) {
            this._recordId = clean;
            const id18 = to18CharId(clean);
            this.activeRecordId = id18;
            this.broadcastCurrentRecord(id18, this.objectApiName);
            if (this.bridgeReady) {
                this.openRecordInInspector(id18, false);
            } else {
                this._pendingRecordId = id18;
                this.syncRecordInspectorInput(id18);
            }
        } else {
            this._recordId = clean;
        }
    }
    @api objectApiName;

    @track activeTab = 'record';
    @track bridgeReady = false;
    @track mountedTools = {
        record: false,
        soql: false,
        import: false,
        metadata: false,
        logs: false,
        events: false,
        health: false,
        users: false
    };
    @track railCollapsedPref = null;
    @track pinnedToolIds = [...DEFAULT_PINNED_TOOL_IDS];
    @track isOrgStatusPopoverOpen = false;
    @track orgInfo = {
        userId: USER_ID,
        username: '',
        orgId: ''
    };
    @track userProfileName = '';
    @track isSafeMode = false;
    @track theme = 'light';

    // Tracked active record ID (from page context, Live Sync, or Record Inspector)
    @track activeRecordId = '';
    _pendingRecordId = '';

    // Global SObjects catalog & keyPrefix map
    allObjectsList = [];
    objectsCatalogVersion = 0;
    @track keyPrefixToObjectMap = { ...STANDARD_KEY_PREFIXES };
    describeCache = new Map();

    // LWC Native Wire state for getObjectInfo & picklist fallback
    @track wiredObjectApiName = '';
    @track wiredRecordTypeId = '';
    wiredUiObjectInfo = null;
    wiredUiPicklists = {};

    // Command Palette (Global Search) & Safety Confirmation Modal state
    @track isCommandPaletteOpen = false;
    @track paletteSavedQueries = [];
    @track paletteQueryHistory = [];
    @track paletteUserResults = [];
    @track isSearchingPaletteUsers = false;
    _paletteUserSearchSeq = 0;
    @track paletteRecordResults = [];
    @track isSearchingPaletteRecords = false;
    _paletteRecordSearchSeq = 0;
    _recordSearchCache = new Map();

    @track safetyModal = {
        isOpen: false,
        isProduction: false,
        isDestructive: false,
        title: '',
        message: '',
        confirmLabel: 'Confirm',
        requiredKeyword: '',
        typedKeyword: ''
    };
    _safetyModalResolver = null;

    // Debug Logs & Trace Flag Manager (Tab 5)
    @track isLoadingLogs = false;
    @track isLoadingLogBody = false;
    @track isDeletingLogs = false;
    @track deleteLogsProgress = '';
    @track logsError = '';
    @track debugLogs = [];
    @track logListFilter = '';
    @track selectedLogId = '';
    @track rawLogBody = '';
    @track traceFlagStatusMessage = '';
    @track isLogSidebarCollapsed = false;
    @track showLogPasteDrawer = false;
    @track pastedLogDraft = '';
    @track localLogMetadata = null;

    // User Quick Search & Actions (Tab 6 & Header Popover)
    @track isUserPopoverOpen = false;
    @track userSearchTerm = '';
    @track userActiveFilter = 'active';
    @track userTypeFilter = 'all';
    @track userSearchResults = [];
    @track isSearchingUsers = false;
    @track userSearchError = '';

    @track selectedUserRecord = null;
    @track selectedUserLogin = null;
    @track selectedUserFreezeSupported = true;
    @track selectedUserNetworks = [];
    @track selectedUserNetworkId = '';
    @track selectedUserTraceFlag = null;
    @track selectedUserDebugModeUnsupported = false;
    @track isLoadingUserDetail = false;

    @track userDebugLevels = [];
    @track selectedUserDebugLevelId = '';
    @track userTraceDurationMinutes = 30;

    @track userPermSets = [];
    @track userPermSetGroups = [];
    @track availablePermSets = [];
    @track availablePermSetGroups = [];
    @track activeUserPermDrawer = '';
    @track isLoadingUserPerms = false;
    @track userPermsError = '';

    @track userActionInProgress = '';
    @track userActionError = '';
    @track logFilterUserId = '';
    @track logFilterUserName = '';

    // Event Streamer & CDC Live Status (Tab 7)
    @track eventStreamStatus = {
        activeSubscriptionCount: 0,
        totalEventCount: 0,
        queuedCount: 0,
        isPaused: false
    };

    // Org Health Status (Tab 8)
    @track orgHealthStatus = {
        warningCount: 0,
        criticalCount: 0,
        alertCount: 0,
        activeAsyncCount: 0,
        failedAsyncCount: 0,
        healthStatus: 'healthy'
    };

    // Proactive Utility Bar Telemetry
    @track telemetryAlerts = [];
    @track isExceptionLogWatchEnabled = false;
    _exceptionLogPollTimer = null;
    _seenExceptionLogIds = new Set();
    _hasSeededExceptionLogBaseline = false;

    _userSearchSeq = 0;
    _userDetailSeq = 0;
    _userPermSeq = 0;

    _catalogLoadPromise = null;
    _describeInFlight = new Map();
    _userSearchCache = new Map();
    _userContextCache = new Map();
    _orgDebugModeUnsupported = false;
    _selectedUserVmCache = null;
    _paletteUsersCache = null;
    _filteredDebugLogsCache = null;
    _railViewModelCache = null;

    // Utility Bar / Console Workspace / Window Transition & Handoff state
    _utilityId = null;
    _enclosingTabId = null;
    _isConsoleNavigation = false;
    _currentPageType = '';
    _labeledConsoleTabId = '';
    @track isUtilityExpanded = false;
    @track isPopOutMenuOpen = false;
    @track isDetachedWindow = false;
    @track followActiveRecord = false;
    _defaultUtilitySize = { width: DEFAULT_UTILITY_WIDTH, height: DEFAULT_UTILITY_HEIGHT };
    _hasCapturedDefaultUtilitySize = false;
    _captureUtilitySizePromise = null;
    _fullWorkspaceBaseUrl = '';
    _instanceId = generateHandoffToken();
    _consumedHandoffToken = '';
    _activeHandoffToken = '';
    _childSnapshotsRestored = false;
    _pendingHandoffSnapshot = null;
    _handoffSafeMode = null;

    _bridgeClient = null;
    _boundMessageHandler = null;
    _boundKeyDownHandler = null;
    _boundStorageHandler = null;
    _boundFocusHandler = null;
    _liveRecordChannel = null;
    _lastSyncedRecordTs = 0;
    _lastBroadcastRecordId = '';
    _pendingToolActions = new Map();
    _pendingToolSnapshots = {};
    _workspaceToolsMeta = buildCommandPaletteTools();

    // Bound callbacks passed to child LWCs
    boundRestRequest = (path, method = 'GET', body = null, responseType = 'json', options = null) =>
        this.restRequest(path, method, body, responseType, options);

    boundGetObjectDescribe = (objectName, options = {}) => this.getObjectDescribe(objectName, options);

    boundResolveObjectName = (recordId) => this.resolveObjectNameFromId(recordId);

    boundConfirmWrite = (config) => this.confirmWriteOperation(config);

    boundCometdSubscribe = (channel, replayId = -1) => this.cometdSubscribe(channel, replayId);

    boundCometdUnsubscribe = (channel) => this.cometdUnsubscribe(channel);

    boundCometdDisconnect = () => this.cometdDisconnect();

    boundGetConsoleRecordTabs = () => this.getConsoleRecordTabs();

    boundGetObjectsCatalog = () => this.allObjectsList;

    // =========================================================================
    // LIFECYCLE & WIRES
    // =========================================================================

    connectedCallback() {
        if (!this.hasDevToolsAccess) return;

        this._bridgeClient = new BridgeClient({
            bridgeId: this._instanceId,
            onBridgeReady: (info) => this.handleBridgeReady(info),
            onCometdEvent: (evt) => this.handleBridgeCometdEvent(evt),
            onCometdError: (err) => this.handleBridgeCometdError(err),
            onLiveRecordSync: (payload) => this.handleIncomingLiveRecord(payload)
        });
        this._boundMessageHandler = this.handleWindowMessage.bind(this);
        window.addEventListener('message', this._boundMessageHandler);
        this._boundKeyDownHandler = this.handleGlobalKeyDown.bind(this);
        window.addEventListener('keydown', this._boundKeyDownHandler);
        try {
            this._boundStorageHandler = this.handleWindowStorage.bind(this);
            window.addEventListener('storage', this._boundStorageHandler);
        } catch {
            // Lightning Web Security (LWS) forbids 'storage' listeners on window;
            // cross-window sync still works via VF bridge relay, BroadcastChannel, and focus sync.
            this._boundStorageHandler = null;
        }
        this._boundFocusHandler = this.handleWindowFocus.bind(this);
        window.addEventListener('focus', this._boundFocusHandler);
        try {
            if (typeof window !== 'undefined' && typeof window.BroadcastChannel === 'function') {
                this._liveRecordChannel = new window.BroadcastChannel('orgcockpit_live_record_v1');
                this._liveRecordChannel.onmessage = (evt) => {
                    const data = evt && evt.data;
                    if (data && data.type === 'THEME_SYNC') {
                        this.theme = data.theme === 'dark' ? 'dark' : 'light';
                        return;
                    }
                    if (data && data.type === 'LOCAL_TIME_SYNC') {
                        this.displayLocalTime = Boolean(data.displayLocalTime);
                        return;
                    }
                    this.handleIncomingLiveRecord(data);
                };
            }
        } catch {
            this._liveRecordChannel = null;
        }

        this.theme = readThemePref();
        this.displayLocalTime = readLocalTimePref();
        this.railCollapsedPref = readRailCollapsedPref();
        this.pinnedToolIds = normalizePinnedToolIds(readPinnedToolsPref());
        this.followActiveRecord = readFollowActiveRecordPref(this.orgInfo.orgId || 'default');
        this.preResolveFullWorkspaceUrl();
        this.ensureToolLoaded(this.activeTab);

        if (this.recordId && isValidSalesforceId(this.recordId)) {
            const id18 = to18CharId(this.recordId);
            this.activeRecordId = id18;
            this._pendingRecordId = id18;
            Promise.resolve().then(() => this.syncRecordInspectorInput(id18));
        }
    }

    renderedCallback() {
        if (this._pendingToolActions.size > 0) {
            Array.from(this._pendingToolActions.keys()).forEach((toolId) => {
                if (this.getToolElement(toolId)) {
                    this.flushPendingToolWork(toolId);
                }
            });
        }
        const pendingSnapshotIds = Object.keys(this._pendingToolSnapshots);
        if (pendingSnapshotIds.length > 0) {
            pendingSnapshotIds.forEach((toolId) => {
                if (this.getToolElement(toolId)) {
                    this.flushPendingToolWork(toolId);
                }
            });
        }
        if (this.isCommandPaletteOpen && !this._commandPaletteFocusedForOpen) {
            const paletteEl = this.getToolElement('command-palette');
            if (paletteEl && typeof paletteEl.focusInput === 'function') {
                this._commandPaletteFocusedForOpen = true;
                paletteEl.focusInput();
            }
        }
        if (!this.isCommandPaletteOpen) {
            this._commandPaletteFocusedForOpen = false;
        }
    }

    disconnectedCallback() {
        this.getToolElement('import')?.stopActiveImport?.();
        this.getToolElement('events')?.unsubscribeAll?.();
        this.getToolElement('health')?.stopAutoRefresh?.();
        if (this._exceptionLogPollTimer) {
            clearInterval(this._exceptionLogPollTimer);
            this._exceptionLogPollTimer = null;
        }
        if (this._bridgeClient) {
            this._bridgeClient.dispose();
            this._bridgeClient = null;
        }
        if (this._safetyModalResolver) {
            this._safetyModalResolver(false);
            this._safetyModalResolver = null;
        }
        if (this._boundMessageHandler) {
            window.removeEventListener('message', this._boundMessageHandler);
            this._boundMessageHandler = null;
        }
        if (this._boundKeyDownHandler) {
            window.removeEventListener('keydown', this._boundKeyDownHandler);
            this._boundKeyDownHandler = null;
        }
        if (this._boundStorageHandler) {
            try {
                window.removeEventListener('storage', this._boundStorageHandler);
            } catch {
                // Ignore storage listener removal restrictions under LWS
            }
            this._boundStorageHandler = null;
        }
        if (this._boundFocusHandler) {
            window.removeEventListener('focus', this._boundFocusHandler);
            this._boundFocusHandler = null;
        }
        if (this._liveRecordChannel) {
            try {
                this._liveRecordChannel.close();
            } catch {
                // Ignore BroadcastChannel close errors
            }
            this._liveRecordChannel = null;
        }
    }

    handleGlobalKeyDown(event) {
        if (!event || !this.hasDevToolsAccess) return;

        if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
            const keyLower = String(event.key || '').toLowerCase();
            if (keyLower === 'k') {
                event.preventDefault();
                if (this.safetyModal.isOpen) return;
                if (this.isCommandPaletteOpen) {
                    this.isCommandPaletteOpen = false;
                } else {
                    this.handleOpenCommandPalette();
                }
                return;
            }
            if (keyLower === 'b') {
                event.preventDefault();
                if (this.safetyModal.isOpen) return;
                this.handleToggleRail();
                return;
            }
            if (keyLower === 'u') {
                event.preventDefault();
                if (this.safetyModal.isOpen) return;
                this.handleToggleUserPopover();
                return;
            }
        }

        if (event.key === 'Escape') {
            if (this.safetyModal.isOpen) {
                this.handleCancelSafetyModal();
                return;
            }
            if (this.isCommandPaletteOpen) {
                this.isCommandPaletteOpen = false;
                return;
            }
            if (this.isPopOutMenuOpen) {
                this.isPopOutMenuOpen = false;
                return;
            }
            if (this.isOrgStatusPopoverOpen) {
                this.isOrgStatusPopoverOpen = false;
                return;
            }
            if (this.isUserPopoverOpen) {
                this.isUserPopoverOpen = false;
            }
        }
    }

    @wire(EnclosingUtilityId)
    wiredEnclosingUtilityId(value) {
        const resolved = value && typeof value === 'object' ? value.data : value;
        const prev = this._utilityId;
        this._utilityId = resolved || null;
        if (this._utilityId) {
            this.isDetachedWindow = false;
            this._pendingHandoffSnapshot = null;
            this._handoffSafeMode = null;
            this._activeHandoffToken = '';
            this.isExceptionLogWatchEnabled = true;
            if (this.bridgeReady) {
                this.syncExceptionLogWatcher();
            }
            if (this.telemetryAlerts.length > 0) {
                this.syncUtilityBarTelemetry();
            }
            if (!prev) {
                this.captureDefaultUtilitySize();
                if (this.activeRecordId && isValidSalesforceId(this.activeRecordId)) {
                    this.broadcastCurrentRecord(this.activeRecordId, this.objectApiName);
                }
            }
        }
    }

    @wire(IsConsoleNavigation)
    wiredIsConsoleNavigation(value) {
        const resolved = value && typeof value === 'object' ? value.data : value;
        this._isConsoleNavigation = Boolean(resolved);
        this.syncConsoleTabAppearance();
    }

    @wire(EnclosingTabId)
    wiredEnclosingTabId(value) {
        const resolved = value && typeof value === 'object' ? value.data : value;
        this._enclosingTabId = resolved || null;
        this.syncConsoleTabAppearance();
    }

    @wire(CurrentPageReference)
    wiredPageRef(pageRef) {
        const state = (pageRef && pageRef.state) || {};
        const attrs = (pageRef && pageRef.attributes) || {};
        this._currentPageType = (pageRef && pageRef.type) || '';
        if (!this.isInUtilityBar) {
            if (state.c__detached === '1' || (typeof window !== 'undefined' && Boolean(window.opener))) {
                this.isDetachedWindow = true;
            }

            const handoffToken = typeof state.c__handoffId === 'string' ? state.c__handoffId.trim() : '';
            if (handoffToken && handoffToken !== this._consumedHandoffToken) {
                this._consumedHandoffToken = handoffToken;
                const snapshot = readWorkspaceHandoff(handoffToken);
                if (snapshot) {
                    this._activeHandoffToken = handoffToken;
                    this._childSnapshotsRestored = false;
                    this._pendingHandoffSnapshot = snapshot;
                    this.applyPendingHandoffUiState(snapshot);
                    if (this.bridgeReady) {
                        this.applyPendingHandoffBridgeState();
                    }
                }
            } else if (typeof state.c__tab === 'string' && VALID_TOOL_IDS.has(state.c__tab)) {
                this.activeTab = state.c__tab;
                this.ensureToolLoaded(this.activeTab);
            }
        }

        let urlRecId = state.c__recordId || state.recordId || attrs.recordId;
        if (!urlRecId && this.isInUtilityBar && typeof window !== 'undefined' && window.location) {
            urlRecId = extractRecordIdFromPathname(window.location.pathname);
        }
        if (urlRecId && isValidSalesforceId(urlRecId)) {
            const id18 = to18CharId(urlRecId);
            this.activeRecordId = id18;
            this._pendingRecordId = id18;
            if (this.isInUtilityBar || Boolean(this.objectApiName)) {
                this.broadcastCurrentRecord(id18, attrs.objectApiName || this.objectApiName);
            }
            if (this.bridgeReady) {
                this.openRecordInInspector(id18, false);
            } else {
                this.syncRecordInspectorInput(id18);
            }
        }
        this.syncConsoleTabAppearance();
    }

    async syncConsoleTabAppearance() {
        if (this.isDetachedWindow && typeof document !== 'undefined') {
            document.title = 'OrgCockpit';
        }
        if (
            !this.hasDevToolsAccess ||
            this.isInUtilityBar ||
            Boolean(this.objectApiName) ||
            this._currentPageType === 'standard__recordPage'
        ) {
            return;
        }
        let targetTabId = this._enclosingTabId;
        if (!targetTabId && this._isConsoleNavigation) {
            try {
                const info = await getFocusedTabInfo();
                const apiName =
                    info &&
                    info.pageReference &&
                    info.pageReference.attributes &&
                    info.pageReference.attributes.apiName;
                const tabUrl = (info && info.url) || '';
                if (info && info.tabId && (apiName === 'OrgCockpit' || String(tabUrl).includes('OrgCockpit'))) {
                    targetTabId = info.tabId;
                }
            } catch {
                // Ignore workspace API lookup failures outside console apps
            }
        }
        if (!targetTabId || targetTabId === this._labeledConsoleTabId) {
            return;
        }
        this._labeledConsoleTabId = targetTabId;
        try {
            await Promise.all([
                setTabLabel(targetTabId, 'OrgCockpit'),
                setTabIcon(targetTabId, 'utility:setup_assistant_guide', { iconAlt: 'OrgCockpit' })
            ]);
        } catch {
            this._labeledConsoleTabId = '';
        }
    }

    @wire(getRecord, { recordId: USER_ID, fields: [PROFILE_NAME_FIELD, USERNAME_FIELD] })
    wiredCurrentUser({ data }) {
        if (data && data.fields) {
            const profNode = data.fields.Profile && data.fields.Profile.value;
            this.userProfileName =
                (profNode && profNode.fields && profNode.fields.Name && profNode.fields.Name.value) || '';
            const uname = data.fields.Username && data.fields.Username.value;
            if (uname) {
                this.orgInfo = { ...this.orgInfo, username: uname };
            }
        }
    }

    @wire(getObjectInfo, { objectApiName: '$wiredObjectApiName' })
    wiredObjectInfoHandler({ data }) {
        if (data) {
            this.wiredUiObjectInfo = data;
            this.wiredRecordTypeId = data.defaultRecordTypeId || '';
            if (data.keyPrefix && data.apiName) {
                this.keyPrefixToObjectMap = {
                    ...this.keyPrefixToObjectMap,
                    [data.keyPrefix]: data.apiName
                };
            }
        }
    }

    @wire(getPicklistValuesByRecordType, {
        objectApiName: '$wiredObjectApiName',
        recordTypeId: '$wiredRecordTypeId'
    })
    wiredPicklistsHandler({ data }) {
        if (data && data.picklistFieldValues) {
            const out = {};
            Object.keys(data.picklistFieldValues).forEach((fName) => {
                out[fName] = (data.picklistFieldValues[fName].values || []).map((v) => ({
                    label: v.label,
                    value: v.value
                }));
            });
            this.wiredUiPicklists = out;
        }
    }

    // =========================================================================
    // ACCESS CONTROL, ENVIRONMENT GUARDRAILS & HEADER GETTERS
    // =========================================================================

    get isDarkMode() {
        return this.theme === 'dark';
    }

    get shellClass() {
        return `devtools-shell${this.isDarkMode ? ' theme-dark' : ''}`;
    }

    get themeToggleClass() {
        return `theme-toggle-btn header-icon-btn${this.isDarkMode ? ' active' : ''}`;
    }

    get themeToggleIcon() {
        return this.isDarkMode ? 'utility:daylight' : 'utility:moon';
    }

    get themeToggleLabel() {
        return this.isDarkMode ? 'Light' : 'Dark';
    }

    get themeToggleTitle() {
        return this.isDarkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    }

    @track displayLocalTime = readLocalTimePref();

    get localTimeToggleClass() {
        return `theme-toggle-btn header-icon-btn${this.displayLocalTime ? ' active' : ''}`;
    }

    get localTimeToggleLabel() {
        return this.displayLocalTime ? 'Local Time ON' : 'UTC Time';
    }

    get localTimeToggleTitle() {
        const tz = getLocalTimeZoneName();
        return this.displayLocalTime
            ? `Displaying timestamps in Local Time (${tz}). Click to switch to original UTC. Exports always use original UTC.`
            : `Displaying original Salesforce UTC timestamps. Click to display in Local Time (${tz}). Exports always use original UTC.`;
    }

    handleToggleLocalTime() {
        const next = !this.displayLocalTime;
        this.displayLocalTime = next;
        writeLocalTimePref(next);
        if (this._liveRecordChannel) {
            try {
                this._liveRecordChannel.postMessage({ type: 'LOCAL_TIME_SYNC', displayLocalTime: next });
            } catch {
                // Ignore BroadcastChannel send errors
            }
        }
    }

    handleToggleTheme() {
        const next = this.isDarkMode ? 'light' : 'dark';
        this.theme = next;
        writeThemePref(next);
        if (this._liveRecordChannel) {
            try {
                this._liveRecordChannel.postMessage({ type: 'THEME_SYNC', theme: next });
            } catch {
                // Ignore BroadcastChannel send errors
            }
        }
    }

    get hasDevToolsAccess() {
        return HAS_DEV_TOOLS_PERM === true;
    }

    get bridgeUrl() {
        return `/apex/OrgCockpitBridge?bridgeId=${encodeURIComponent(this._instanceId)}`;
    }

    get apiVersionLabel() {
        return this.orgInfo.apiVersion;
    }

    get orgEnvironment() {
        const origin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
        return resolveOrgEnvironment(this.orgInfo, origin);
    }

    get isProductionOrg() {
        return this.orgEnvironment.isProduction;
    }

    get headerClass() {
        return this.orgEnvironment.headerClass;
    }

    get bridgeStatusClass() {
        return this.bridgeReady ? 'status-pill ready' : 'status-pill connecting';
    }

    get bridgeStatusIcon() {
        return this.bridgeReady ? 'utility:connected_apps' : 'utility:sync';
    }

    get bridgeStatusLabel() {
        return this.bridgeReady ? 'REST & UI API Active' : 'Connecting Bridge...';
    }

    get safeModeBtnClass() {
        return `safe-mode-trigger header-icon-btn ${this.isSafeMode ? 'locked' : 'unlocked'}`;
    }

    get safeModeIcon() {
        return this.isSafeMode ? 'utility:lock' : 'utility:unlock';
    }

    get safeModeIconVariant() {
        return this.isSafeMode ? '' : 'inverse';
    }

    get safeModeBtnLabel() {
        return this.isSafeMode ? 'Safe Mode: ON' : 'Safe Mode: OFF';
    }

    get safeModeBtnTitle() {
        return this.isSafeMode
            ? 'Read-Only Safe Mode is ON (writes, imports, deletes, and user mutations blocked). Click to unlock.'
            : 'Read-Only Safe Mode is OFF. Click to lock all write operations.';
    }

    get prodBannerClass() {
        return `prod-guard-banner ${this.isSafeMode ? 'safe' : 'unlocked'}`;
    }

    get prodBannerMessage() {
        return this.isSafeMode
            ? 'Read-Only Safe Mode is active — writes, bulk imports, deletes, and user mutations are locked.'
            : 'Caution: Writes are unlocked in Production. Destructive & bulk actions require explicit confirmation.';
    }

    get prodBannerActionLabel() {
        return this.isSafeMode ? 'Unlock Writes' : 'Enable Safe Mode';
    }

    getSafeModeStorageKey() {
        const orgId = (this.orgInfo && this.orgInfo.orgId) || 'default';
        return `orgcockpit_safe_mode_${orgId}`;
    }

    handleToggleSafeMode() {
        const next = !this.isSafeMode;
        this.isSafeMode = next;
        try {
            window.sessionStorage.setItem(this.getSafeModeStorageKey(), String(next));
        } catch {
            // Ignore sessionStorage restrictions
        }
        this.showToast(
            next ? 'Safe Mode Enabled' : 'Safe Mode Unlocked',
            next
                ? 'Read-Only Safe Mode locked all write, delete, import, and user mutation actions.'
                : 'Write operations are now unlocked for this session.',
            next ? 'info' : 'warning'
        );
    }

    // =========================================================================
    // SAFETY CONFIRMATION GATE MODAL
    // =========================================================================

    get safetyModalHeaderClass() {
        return `safety-modal-header ${this.safetyModal.isDestructive ? 'destructive' : 'caution'}`;
    }

    get isSafetyConfirmDisabled() {
        const req = this.safetyModal.requiredKeyword || '';
        if (!req) return false;
        return (this.safetyModal.typedKeyword || '').trim() !== req;
    }

    confirmWriteOperation({
        operationType,
        objectName = 'Record',
        recordCount = 1,
        recordId = '',
        scopeLabel = ''
    } = {}) {
        if (operationType === 'simulate_dry_run') {
            if (!this.isProductionOrg) {
                return Promise.resolve(true);
            }
            if (this._safetyModalResolver) {
                this._safetyModalResolver(false);
                this._safetyModalResolver = null;
            }
            const orgLabel = this.orgInfo.orgName || this.orgInfo.orgId || 'this org';
            this.safetyModal = {
                isOpen: true,
                isProduction: true,
                isDestructive: false,
                title: 'Confirm Production Dry-Run Simulation',
                message: `Run a Savepoint + Rollback dry-run on ${recordCount} ${objectName} record(s) in PRODUCTION (${orgLabel})? Database mutations are rolled back (0 DB writes), but non-transactional side effects such as Publish-Immediately Platform Events, external callouts, or Auto-Number increments cannot be rolled back.`,
                confirmLabel: 'Run Dry-Run Simulation',
                requiredKeyword: '',
                typedKeyword: ''
            };
            return new Promise((resolve) => {
                this._safetyModalResolver = resolve;
            });
        }

        if (this.isSafeMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header before executing write actions.',
                'warning'
            );
            return Promise.resolve(false);
        }

        const isDelete =
            operationType === 'row_delete' || operationType === 'import_delete' || operationType === 'logs_delete_all';
        const isJobAbort = operationType === 'job_abort';
        const isDestructive = isDelete || isJobAbort;
        if (!isDestructive && !this.isProductionOrg) {
            return Promise.resolve(true);
        }

        if (this._safetyModalResolver) {
            this._safetyModalResolver(false);
            this._safetyModalResolver = null;
        }

        const isMassWrite =
            (operationType === 'import_update' || operationType === 'import_upsert') && recordCount >= 10;
        let requiredKeyword = '';
        if (this.isProductionOrg && isDelete) {
            requiredKeyword = 'DELETE';
        } else if (this.isProductionOrg && isJobAbort) {
            requiredKeyword = 'ABORT';
        } else if (this.isProductionOrg && isMassWrite) {
            requiredKeyword = 'CONFIRM';
        }

        const orgLabel = this.orgInfo.orgName || this.orgInfo.orgId || 'this org';
        let title = 'Confirm Write Operation';
        let message = `Proceed with updating ${recordCount} ${objectName} record(s)?`;
        let confirmLabel = 'Confirm Write';

        if (operationType === 'row_delete') {
            title = this.isProductionOrg ? 'Confirm Production Record Deletion' : 'Confirm Record Deletion';
            message = `Delete ${objectName} record ${recordId || ''} in ${this.isProductionOrg ? `PRODUCTION (${orgLabel})` : orgLabel} (moved to Recycle Bin)?`;
            confirmLabel = 'Delete Record';
        } else if (operationType === 'import_delete') {
            title = this.isProductionOrg ? 'Confirm Production Bulk Delete' : 'Confirm Bulk Delete';
            message = `Delete ${recordCount} ${objectName} record(s) in ${this.isProductionOrg ? `PRODUCTION (${orgLabel})` : orgLabel} (moved to Recycle Bin)?`;
            confirmLabel = `Delete ${recordCount} Record(s)`;
        } else if (operationType === 'logs_delete_all') {
            const scopeSuffix = scopeLabel ? ` ${scopeLabel}` : '';
            title = this.isProductionOrg ? 'Confirm Production Delete All Logs' : 'Confirm Delete All Debug Logs';
            message = `Permanently delete all ${recordCount} ApexLog record(s)${scopeSuffix} in ${
                this.isProductionOrg ? `PRODUCTION (${orgLabel})` : orgLabel
            }? This action cannot be undone.`;
            confirmLabel = `Delete ${recordCount} Log(s)`;
        } else if (operationType === 'record_clone') {
            const sourceSuffix = recordId ? ` (cloned from ${recordId})` : '';
            title = 'Confirm Production Record Clone';
            message = `Create a new ${objectName} record${sourceSuffix} in PRODUCTION (${orgLabel})?`;
            confirmLabel = 'Create Clone';
        } else if (operationType && operationType.startsWith('import_')) {
            const actionName = operationType.replace('import_', '').toUpperCase();
            title = `Confirm Production ${actionName}`;
            message = `Execute ${actionName} on ${recordCount} ${objectName} record(s) in PRODUCTION (${orgLabel})?`;
            confirmLabel = `Run ${actionName}`;
        } else if (operationType === 'record_save' || operationType === 'grid_save') {
            title = 'Confirm Production Update';
            message = `Save ${recordCount} pending change(s) on ${objectName} in PRODUCTION (${orgLabel})?`;
            confirmLabel = 'Save Changes';
        } else if (operationType === 'user_update') {
            title = 'Confirm Production User Change';
            message = `Apply this User / Permission change in PRODUCTION (${orgLabel})?`;
            confirmLabel = 'Apply Change';
        } else if (operationType === 'event_publish') {
            title = 'Confirm Production Event Publish';
            message = `Publish a Platform Event (${objectName}) in PRODUCTION (${orgLabel})?`;
            confirmLabel = 'Publish Event';
        } else if (operationType === 'job_abort') {
            title = this.isProductionOrg ? 'Confirm Production Job Abort' : 'Confirm Job Abort';
            message = `Abort ${objectName} (${recordId || ''}) via System.abortJob in ${
                this.isProductionOrg ? `PRODUCTION (${orgLabel})` : orgLabel
            }?`;
            confirmLabel = 'Abort Job';
        }

        this.safetyModal = {
            isOpen: true,
            isProduction: this.isProductionOrg,
            isDestructive,
            title,
            message,
            confirmLabel,
            requiredKeyword,
            typedKeyword: ''
        };

        return new Promise((resolve) => {
            this._safetyModalResolver = resolve;
        });
    }

    handleSafetyKeywordInput(event) {
        this.safetyModal = {
            ...this.safetyModal,
            typedKeyword: event.target.value || ''
        };
    }

    handleSafetyModalKeyDown(event) {
        if (event.key === 'Enter' && !this.isSafetyConfirmDisabled) {
            event.preventDefault();
            this.handleConfirmSafetyModal();
        } else if (event.key === 'Escape') {
            event.preventDefault();
            this.handleCancelSafetyModal();
        }
    }

    handleSafetyModalDialogClick(event) {
        event.stopPropagation();
    }

    handleConfirmSafetyModal() {
        if (this.isSafetyConfirmDisabled) return;
        const resolver = this._safetyModalResolver;
        this._safetyModalResolver = null;
        this.safetyModal = { ...this.safetyModal, isOpen: false, typedKeyword: '' };
        if (resolver) resolver(true);
    }

    handleCancelSafetyModal() {
        const resolver = this._safetyModalResolver;
        this._safetyModalResolver = null;
        this.safetyModal = { ...this.safetyModal, isOpen: false, typedKeyword: '' };
        if (resolver) resolver(false);
    }

    // =========================================================================
    // VF BRIDGE COMMUNICATION & CATALOG CACHE
    // =========================================================================

    handleBridgeIframeLoad() {
        this.callBridge('GET_ORG_INFO', {})
            .then((info) => this.handleBridgeReady(info))
            .catch(() => {});
    }

    handleBridgeReady(info) {
        if (info) {
            this.orgInfo = { ...this.orgInfo, ...info };
        }
        if (this.bridgeReady) return;

        const orgKey = (this.orgInfo && this.orgInfo.orgId) || 'default';
        this.followActiveRecord = readFollowActiveRecordPref(orgKey);

        if (typeof this._handoffSafeMode === 'boolean') {
            this.isSafeMode = this._handoffSafeMode;
            try {
                window.sessionStorage.setItem(this.getSafeModeStorageKey(), String(this.isSafeMode));
            } catch {
                // Ignore sessionStorage restrictions
            }
        } else {
            try {
                const savedSafe = window.sessionStorage.getItem(this.getSafeModeStorageKey());
                if (savedSafe === 'true' || savedSafe === 'false') {
                    this.isSafeMode = savedSafe === 'true';
                } else if (this.isProductionOrg) {
                    this.isSafeMode = true;
                }
            } catch {
                if (this.isProductionOrg) {
                    this.isSafeMode = true;
                }
            }
        }

        this.bridgeReady = true;
        this.initializeCatalogAndContext();
        this.applyPendingHandoffBridgeState();
        this.syncExceptionLogWatcher();
        if (this.isInUtilityBar && this.activeRecordId && isValidSalesforceId(this.activeRecordId)) {
            this.broadcastCurrentRecord(this.activeRecordId, this.objectApiName, true);
        } else if (!this.isInUtilityBar && this.followActiveRecord) {
            this.syncLatestActiveRecord();
        }
        if (this.activeTab === 'users' || this.isUserPopoverOpen) {
            if (this.userSearchResults.length === 0) {
                this.runUserSearch();
            }
            this.ensureUserDebugLevelsLoaded();
        }
    }

    handleWindowMessage(event) {
        if (this._bridgeClient) {
            this._bridgeClient.handleMessage(event);
        }
    }

    callBridge(action, payload, timeoutMs = 30000) {
        if (!this._bridgeClient) {
            return Promise.reject(new Error('Visualforce REST bridge is not initialized.'));
        }
        const iframe = this.template.querySelector('.bridge-iframe');
        return this._bridgeClient.callBridge(iframe, action, payload, timeoutMs);
    }

    async restRequest(path, method = 'GET', body = null, responseType = 'json', options = null) {
        if (!this._bridgeClient) {
            return Promise.reject(new Error('Visualforce REST bridge is not initialized.'));
        }
        const iframe = this.template.querySelector('.bridge-iframe');
        return this._bridgeClient.restRequest(iframe, path, method, body, responseType, options);
    }

    cometdSubscribe(channel, replayId = -1) {
        if (!this._bridgeClient) {
            return Promise.reject(new Error('Visualforce REST bridge is not initialized.'));
        }
        const iframe = this.template.querySelector('.bridge-iframe');
        return this._bridgeClient.cometdSubscribe(iframe, channel, replayId);
    }

    cometdUnsubscribe(channel) {
        if (!this._bridgeClient) {
            return Promise.resolve();
        }
        const iframe = this.template.querySelector('.bridge-iframe');
        return this._bridgeClient.cometdUnsubscribe(iframe, channel);
    }

    cometdDisconnect() {
        if (!this._bridgeClient) {
            return Promise.resolve();
        }
        const iframe = this.template.querySelector('.bridge-iframe');
        return this._bridgeClient.cometdDisconnect(iframe);
    }

    handleBridgeCometdEvent(evt) {
        this.getToolElement('events')?.receiveBridgeEvent?.(evt);
    }

    handleBridgeCometdError(err) {
        this.getToolElement('events')?.receiveBridgeError?.(err);
    }

    hydrateCatalogFromSessionCache() {
        if (this.allObjectsList.length > 0) return true;
        const cacheKey = this.getCatalogCacheKey();
        if (cacheKey && typeof window !== 'undefined' && window.sessionStorage) {
            try {
                const raw = window.sessionStorage.getItem(cacheKey);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (
                        parsed &&
                        Array.isArray(parsed.sobjects) &&
                        Number.isFinite(parsed.ts) &&
                        Date.now() - parsed.ts <= 15 * 60 * 1000
                    ) {
                        this.applyGlobalObjectsList(parsed.sobjects);
                        return true;
                    }
                }
            } catch {
                // Ignore sessionStorage read/parse errors
            }
        }
        return false;
    }

    async initializeCatalogAndContext() {
        this.hydrateCatalogFromSessionCache();
        if (this._pendingRecordId) {
            const pending = this._pendingRecordId;
            this._pendingRecordId = '';
            this.openRecordInInspector(pending, false);
        }
        const activeMeta = getToolById(this.activeTab);
        if (this.allObjectsList.length === 0 && activeMeta && activeMeta.needsObjectCatalog) {
            await this.loadGlobalObjectsCatalog();
        }
    }

    getCatalogCacheKey() {
        const orgId = (this.orgInfo && this.orgInfo.orgId) || '';
        const apiVersion = (this.orgInfo && this.orgInfo.apiVersion) || '';
        return orgId ? `orgcockpit_sobjects_v2_${orgId}_${apiVersion || 'default'}` : '';
    }

    applyGlobalObjectsList(list) {
        const nextPrefixes = { ...this.keyPrefixToObjectMap };
        const source = Array.isArray(list) ? list : [];
        const normalized = [];
        for (let i = 0; i < source.length; i++) {
            const o = source[i];
            if (!o || !o.name) continue;
            const name = String(o.name);
            const label = o.label ? String(o.label) : name;
            const keyPrefix = o.keyPrefix ? String(o.keyPrefix) : '';
            if (keyPrefix) {
                nextPrefixes[keyPrefix] = name;
            }
            normalized.push({
                name,
                label,
                keyPrefix,
                custom: o.custom === true,
                queryable: o.queryable === true,
                searchable: o.searchable === true,
                createable: o.createable === true,
                updateable: o.updateable === true,
                deletable: o.deletable === true,
                _nameLower: name.toLowerCase(),
                _labelLower: label.toLowerCase(),
                _prefixLower: keyPrefix.toLowerCase()
            });
        }
        this.keyPrefixToObjectMap = nextPrefixes;
        this.allObjectsList = normalized;
        this.objectsCatalogVersion += 1;
    }

    async loadGlobalObjectsCatalog() {
        if (this.allObjectsList.length > 0) return;

        if (this.hydrateCatalogFromSessionCache()) {
            return;
        }

        if (this._catalogLoadPromise) {
            await this._catalogLoadPromise;
            return;
        }

        this._catalogLoadPromise = (async () => {
            try {
                const res = await this.restRequest('/sobjects/');
                const sobjects = (res && res.body && res.body.sobjects) || [];
                const list = sobjects.map((o) => ({
                    name: o.name,
                    label: o.label || o.name,
                    keyPrefix: o.keyPrefix || '',
                    custom: o.custom === true,
                    queryable: o.queryable === true,
                    searchable: o.searchable === true,
                    createable: o.createable === true,
                    updateable: o.updateable === true,
                    deletable: o.deletable === true
                }));
                list.sort((a, b) => a.name.localeCompare(b.name));
                this.applyGlobalObjectsList(list);

                const cacheKey = this.getCatalogCacheKey();
                if (cacheKey && typeof window !== 'undefined' && window.sessionStorage) {
                    try {
                        window.sessionStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), sobjects: list }));
                    } catch {
                        // Ignore sessionStorage quota errors
                    }
                }
            } catch {
                // Ignore if offline
            } finally {
                this._catalogLoadPromise = null;
            }
        })();

        await this._catalogLoadPromise;
        if (this.activeTab === 'soql') {
            this.getToolElement('soql')?.refreshAutocomplete?.();
        }
    }

    async getObjectDescribe(objectName, { useToolingApi = false, allowUiFallback = true } = {}) {
        if (!objectName) return null;
        const clean = objectName.trim();
        const endpointPrefix = useToolingApi ? '/tooling/sobjects/' : '/sobjects/';
        const cacheKey = endpointPrefix + clean.toLowerCase();
        if (this.describeCache.has(cacheKey)) {
            return this.describeCache.get(cacheKey);
        }
        if (this._describeInFlight.has(cacheKey)) {
            return this._describeInFlight.get(cacheKey);
        }

        const requestPromise = (async () => {
            try {
                const res = await this.restRequest(`${endpointPrefix}${encodeURIComponent(clean)}/describe`);
                const desc = res && res.body;
                if (desc) {
                    this.describeCache.set(cacheKey, desc);
                    if (desc.keyPrefix && this.keyPrefixToObjectMap[desc.keyPrefix] !== desc.name) {
                        this.keyPrefixToObjectMap = {
                            ...this.keyPrefixToObjectMap,
                            [desc.keyPrefix]: desc.name
                        };
                    }
                    return desc;
                }
            } catch (e) {
                if (allowUiFallback) {
                    this.wiredObjectApiName = clean;
                    if (
                        this.wiredUiObjectInfo &&
                        this.wiredUiObjectInfo.apiName.toLowerCase() === clean.toLowerCase()
                    ) {
                        return this.convertUiObjectInfoToDescribe(this.wiredUiObjectInfo);
                    }
                }
                throw e;
            } finally {
                this._describeInFlight.delete(cacheKey);
            }
            return null;
        })();

        this._describeInFlight.set(cacheKey, requestPromise);
        return requestPromise;
    }

    convertUiObjectInfoToDescribe(uiInfo) {
        const fields = Object.values(uiInfo.fields || {}).map((f) => ({
            name: f.apiName,
            label: f.label,
            type: (f.dataType || 'string').toLowerCase(),
            custom: f.custom === true,
            calculated: f.calculated === true,
            updateable: f.updateable === true,
            nillable: !f.required,
            unique: f.unique === true,
            length: f.length || 0,
            precision: f.precision || 0,
            scale: f.scale || 0,
            inlineHelpText: f.inlineHelpText || '',
            calculatedFormula: '',
            referenceTo: (f.referenceToInfos || []).map((r) => r.apiName),
            relationshipName: f.relationshipName || '',
            picklistValues: this.wiredUiPicklists[f.apiName] || []
        }));
        const childRelationships = (uiInfo.childRelationships || []).map((cr) => ({
            relationshipName: cr.relationshipName,
            childSObject: cr.childObjectApiName,
            field: cr.fieldName,
            cascadeDelete: false
        }));
        const recordTypeInfos = Object.values(uiInfo.recordTypeInfos || {}).map((rt) => ({
            name: rt.name,
            developerName: rt.name,
            recordTypeId: rt.recordTypeId,
            active: rt.available !== false,
            defaultRecordTypeMapping: rt.defaultRecordTypeMapping === true
        }));
        return {
            name: uiInfo.apiName,
            label: uiInfo.label,
            keyPrefix: uiInfo.keyPrefix,
            custom: uiInfo.custom,
            fields,
            childRelationships,
            recordTypeInfos
        };
    }

    async resolveObjectNameFromId(recordId) {
        const prefix = recordId.substring(0, 3);
        if (this.keyPrefixToObjectMap[prefix]) {
            return this.keyPrefixToObjectMap[prefix];
        }
        if (this.allObjectsList.length === 0) {
            await this.loadGlobalObjectsCatalog();
            if (this.keyPrefixToObjectMap[prefix]) {
                return this.keyPrefixToObjectMap[prefix];
            }
        }
        try {
            const q = `SELECT QualifiedApiName FROM EntityDefinition WHERE KeyPrefix = '${prefix}' LIMIT 1`;
            const res = await this.restRequest(`/query/?q=${encodeURIComponent(q)}`);
            const recs = (res && res.body && res.body.records) || [];
            if (recs.length > 0 && recs[0].QualifiedApiName) {
                this.keyPrefixToObjectMap = {
                    ...this.keyPrefixToObjectMap,
                    [prefix]: recs[0].QualifiedApiName
                };
                return recs[0].QualifiedApiName;
            }
        } catch {
            // Fall back
        }
        return null;
    }

    // =========================================================================
    // DYNAMIC TOOL LOADER, PENDING-ACTION QUEUE & LEFT RAIL NAVIGATION
    // =========================================================================

    getToolElement(toolId) {
        return this.template.querySelector(`[data-tool-component="${toolId}"]`);
    }

    queueToolAction(toolId, method, args = []) {
        if (!toolId || !method) return;
        const list = this._pendingToolActions.get(toolId) || [];
        list.push({ method, args });
        this._pendingToolActions.set(toolId, list);
    }

    flushPendingToolWork(toolId) {
        const el = this.getToolElement(toolId);
        if (!el) return;
        if (this._pendingToolSnapshots[toolId]) {
            const snap = this._pendingToolSnapshots[toolId];
            delete this._pendingToolSnapshots[toolId];
            if (typeof el.restoreWorkspaceSnapshot === 'function') {
                el.restoreWorkspaceSnapshot(snap);
            }
        }
        if (toolId === 'record' && this._pendingRecordId && !this.bridgeReady) {
            if (typeof el.setRecordIdInput === 'function') {
                el.setRecordIdInput(this._pendingRecordId);
            }
        }
        const queued = this._pendingToolActions.get(toolId);
        if (queued && queued.length > 0) {
            this._pendingToolActions.delete(toolId);
            queued.forEach(({ method, args }) => {
                if (typeof el[method] === 'function') {
                    el[method](...(args || []));
                }
            });
        }
    }

    async ensureToolLoaded(toolId) {
        const tool = getToolById(toolId);
        if (!tool) return null;

        if (tool.needsObjectCatalog && this.bridgeReady && this.allObjectsList.length === 0) {
            this.loadGlobalObjectsCatalog();
        }

        if (!this.mountedTools[toolId]) {
            this.mountedTools = { ...this.mountedTools, [toolId]: true };
        }

        await Promise.resolve();
        await Promise.resolve();
        this.flushPendingToolWork(toolId);
        return true;
    }

    async ensureCommandPaletteLoaded() {
        await Promise.resolve();
        await Promise.resolve();
        this.getToolElement('command-palette')?.focusInput?.();
        return true;
    }

    invokeToolMethod(toolId, method, args = [], { activate = false, loadIfMissing = true } = {}) {
        if (activate) {
            this.switchToTab(toolId);
        }
        const el = this.getToolElement(toolId);
        if (el && typeof el[method] === 'function') {
            return el[method](...(args || []));
        }
        if (loadIfMissing) {
            this.queueToolAction(toolId, method, args);
            return this.ensureToolLoaded(toolId);
        }
        return undefined;
    }

    get isTabRecord() {
        return this.activeTab === 'record';
    }
    get isTabSoql() {
        return this.activeTab === 'soql';
    }
    get isTabImport() {
        return this.activeTab === 'import';
    }
    get isTabMetadata() {
        return this.activeTab === 'metadata';
    }
    get isTabLogs() {
        return this.activeTab === 'logs';
    }
    get isTabUsers() {
        return this.activeTab === 'users';
    }
    get isTabEvents() {
        return this.activeTab === 'events';
    }
    get isTabHealth() {
        return this.activeTab === 'health';
    }

    get isNotTabRecord() {
        return !this.isTabRecord;
    }
    get isNotTabSoql() {
        return !this.isTabSoql;
    }
    get isNotTabImport() {
        return !this.isTabImport;
    }
    get isNotTabMetadata() {
        return !this.isTabMetadata;
    }
    get isNotTabEvents() {
        return !this.isTabEvents;
    }
    get isNotTabHealth() {
        return !this.isTabHealth;
    }
    get isNotTabLogs() {
        return !this.isTabLogs;
    }
    get isNotTabUsers() {
        return !this.isTabUsers;
    }

    get shouldRenderRecordPane() {
        return Boolean(this.mountedTools.record || this.isTabRecord);
    }
    get shouldRenderSoqlPane() {
        return Boolean(this.mountedTools.soql || this.isTabSoql);
    }
    get shouldRenderImportPane() {
        return Boolean(this.mountedTools.import || this.isTabImport);
    }
    get shouldRenderMetadataPane() {
        return Boolean(this.mountedTools.metadata || this.isTabMetadata);
    }
    get shouldRenderEventsPane() {
        return Boolean(this.mountedTools.events || this.isTabEvents);
    }
    get shouldRenderHealthPane() {
        return Boolean(this.mountedTools.health || this.isTabHealth);
    }
    get shouldRenderLogsPane() {
        return Boolean(this.mountedTools.logs || this.isTabLogs);
    }
    get shouldRenderUsersPane() {
        return Boolean(this.mountedTools.users || this.isTabUsers);
    }

    get isRailCollapsed() {
        if (typeof this.railCollapsedPref === 'boolean') {
            return this.railCollapsedPref;
        }
        return this.isInUtilityBar;
    }

    get isRailExpanded() {
        return !this.isRailCollapsed;
    }

    get railClass() {
        return `workspace-rail ${this.isRailCollapsed ? 'collapsed' : 'expanded'}`;
    }

    get railCollapseIcon() {
        return this.isRailCollapsed ? 'utility:chevronright' : 'utility:chevronleft';
    }

    get railCollapseTitle() {
        return this.isRailCollapsed
            ? 'Expand navigation rail (Cmd+B / Ctrl+B)'
            : 'Collapse navigation rail (Cmd+B / Ctrl+B)';
    }

    get workspaceToolsForPalette() {
        return this._workspaceToolsMeta;
    }

    get railViewModel() {
        const critical = this.orgHealthStatus?.criticalCount || 0;
        const failed = this.orgHealthStatus?.failedAsyncCount || 0;
        const eventStreamBadgeLabel = this.eventStreamBadgeLabel;
        const orgHealthBadgeLabel = this.orgHealthBadgeLabel;
        const orgHealthBadgeClass = this.orgHealthBadgeClass;
        const cache = this._railViewModelCache;
        if (
            cache &&
            cache.activeTab === this.activeTab &&
            cache.pinnedToolIds === this.pinnedToolIds &&
            cache.eventStreamBadgeLabel === eventStreamBadgeLabel &&
            cache.orgHealthBadgeLabel === orgHealthBadgeLabel &&
            cache.orgHealthBadgeClass === orgHealthBadgeClass &&
            cache.critical === critical &&
            cache.failed === failed
        ) {
            return cache.result;
        }
        const badgesByToolId = {};
        if (eventStreamBadgeLabel) {
            badgesByToolId.events = {
                label: eventStreamBadgeLabel,
                pillClass: 'nav-live-pill',
                dotClass: 'rail-badge-dot live'
            };
        }
        if (orgHealthBadgeLabel) {
            badgesByToolId.health = {
                label: orgHealthBadgeLabel,
                pillClass: orgHealthBadgeClass,
                dotClass: critical > 0 || failed > 0 ? 'rail-badge-dot critical' : 'rail-badge-dot warn'
            };
        }
        const result = buildRailViewModel({
            activeTab: this.activeTab,
            pinnedToolIds: this.pinnedToolIds,
            badgesByToolId
        });
        this._railViewModelCache = {
            activeTab: this.activeTab,
            pinnedToolIds: this.pinnedToolIds,
            eventStreamBadgeLabel,
            orgHealthBadgeLabel,
            orgHealthBadgeClass,
            critical,
            failed,
            result
        };
        return result;
    }

    get hasPinnedTools() {
        return this.railViewModel.pinnedItems.length > 0;
    }

    get orgStatusTriggerClass() {
        return `org-status-trigger ${this.bridgeReady ? 'ready' : 'connecting'}${
            this.isOrgStatusPopoverOpen ? ' active' : ''
        }`;
    }

    get orgStatusDotClass() {
        return `status-dot ${this.bridgeReady ? 'ready' : 'connecting'}`;
    }

    get orgStatusShortLabel() {
        if (!this.bridgeReady) {
            return 'Connecting Bridge...';
        }
        return this.orgInfo.username || 'Connected';
    }

    get orgStatusTriggerTitle() {
        const parts = [this.bridgeStatusLabel];
        if (this.apiVersionLabel) parts.push(`API ${this.apiVersionLabel}`);
        if (this.orgInfo.username) parts.push(this.orgInfo.username);
        if (this.userProfileName) parts.push(this.userProfileName);
        return parts.join(' • ');
    }

    handleToggleRail() {
        const next = !this.isRailCollapsed;
        this.railCollapsedPref = next;
        writeRailCollapsedPref(next);
    }

    handleTogglePinTool(event) {
        if (event && typeof event.stopPropagation === 'function') {
            event.stopPropagation();
        }
        const toolId = event && event.currentTarget && event.currentTarget.dataset.tool;
        if (!toolId || !VALID_TOOL_IDS.has(toolId)) return;
        const exists = this.pinnedToolIds.includes(toolId);
        const next = exists ? this.pinnedToolIds.filter((id) => id !== toolId) : [...this.pinnedToolIds, toolId];
        this.pinnedToolIds = next;
        writePinnedToolsPref(next);
    }

    handleToggleOrgStatusPopover() {
        this.isCommandPaletteOpen = false;
        this.isUserPopoverOpen = false;
        this.isPopOutMenuOpen = false;
        this.isOrgStatusPopoverOpen = !this.isOrgStatusPopoverOpen;
    }

    handleCloseOrgStatusPopover() {
        this.isOrgStatusPopoverOpen = false;
    }

    handleCopyOrgId() {
        if (this.orgInfo && this.orgInfo.orgId) {
            this.copyToClipboard(this.orgInfo.orgId, 'Org ID copied!');
        }
    }

    handleCopyUsername() {
        if (this.orgInfo && this.orgInfo.username) {
            this.copyToClipboard(this.orgInfo.username, 'Username copied!');
        }
    }

    get eventStreamBadgeLabel() {
        const subs = this.eventStreamStatus?.activeSubscriptionCount || 0;
        const count = this.eventStreamStatus?.totalEventCount || 0;
        if (subs <= 0) return '';
        return count > 0 ? `${subs} live • ${count}` : `${subs} live`;
    }

    get orgHealthBadgeLabel() {
        const critical = this.orgHealthStatus?.criticalCount || 0;
        const alertCount = this.orgHealthStatus?.alertCount || 0;
        const failed = this.orgHealthStatus?.failedAsyncCount || 0;
        if (critical > 0) return `${critical} critical`;
        if (alertCount > 0) return `${alertCount} warn`;
        if (failed > 0) return `${failed} failed`;
        return '';
    }

    get orgHealthBadgeClass() {
        const critical = this.orgHealthStatus?.criticalCount || 0;
        const failed = this.orgHealthStatus?.failedAsyncCount || 0;
        return critical > 0 || failed > 0 ? 'nav-alert-pill critical' : 'nav-alert-pill warn';
    }

    get quickUserTriggerClass() {
        return `quick-user-trigger header-icon-btn${this.isUserPopoverOpen ? ' active' : ''}`;
    }

    get selectedUserViewModel() {
        if (!this.selectedUserRecord) return null;
        const currentUserId = this.orgInfo.userId || USER_ID;
        const orgId = this.orgInfo.orgId || '';
        const vfOrigin = this.orgInfo.vfOrigin || '';
        const cache = this._selectedUserVmCache;
        if (
            cache &&
            cache.user === this.selectedUserRecord &&
            cache.userLogin === this.selectedUserLogin &&
            cache.freezeSupported === this.selectedUserFreezeSupported &&
            cache.userNetworks === this.selectedUserNetworks &&
            cache.selectedNetworkId === this.selectedUserNetworkId &&
            cache.traceFlag === this.selectedUserTraceFlag &&
            cache.debugModeUnsupported === this.selectedUserDebugModeUnsupported &&
            cache.currentUserId === currentUserId &&
            cache.orgId === orgId &&
            cache.vfOrigin === vfOrigin &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const currentOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';
        const result = buildSelectedUserViewModel({
            user: this.selectedUserRecord,
            userLogin: this.selectedUserLogin,
            freezeSupported: this.selectedUserFreezeSupported,
            userNetworks: this.selectedUserNetworks,
            displayLocalTime: this.displayLocalTime,
            selectedNetworkId: this.selectedUserNetworkId,
            traceFlagSummary: this.selectedUserTraceFlag,
            debugModeUnsupported: this.selectedUserDebugModeUnsupported,
            currentUserId,
            orgId,
            currentOrigin,
            vfOrigin
        });
        this._selectedUserVmCache = {
            user: this.selectedUserRecord,
            userLogin: this.selectedUserLogin,
            freezeSupported: this.selectedUserFreezeSupported,
            userNetworks: this.selectedUserNetworks,
            selectedNetworkId: this.selectedUserNetworkId,
            traceFlag: this.selectedUserTraceFlag,
            debugModeUnsupported: this.selectedUserDebugModeUnsupported,
            currentUserId,
            orgId,
            vfOrigin,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    switchToTab(tab) {
        if (!tab || !VALID_TOOL_IDS.has(tab)) return;
        this.isUserPopoverOpen = false;
        this.isOrgStatusPopoverOpen = false;
        this.activeTab = tab;
        this.ensureToolLoaded(tab);
        if (tab === 'soql') {
            this.invokeToolMethod('soql', 'refreshAutocomplete', [], { loadIfMissing: false });
        } else if (tab === 'logs' && this.debugLogs.length === 0 && this.bridgeReady) {
            this.handleRefreshDebugLogs();
        } else if (tab === 'users' && this.bridgeReady) {
            if (this.userSearchResults.length === 0) {
                this.runUserSearch();
            }
            this.ensureUserDebugLevelsLoaded();
        }
    }

    handleSwitchTab(event) {
        const tab = event.currentTarget.dataset.tab;
        this.switchToTab(tab);
    }

    syncRecordInspectorInput(recordId) {
        this.getToolElement('record')?.setRecordIdInput?.(recordId);
    }

    openRecordInInspector(recordId, switchTab = true) {
        if (!isValidSalesforceId(recordId)) return;
        const id18 = to18CharId(recordId);
        this.activeRecordId = id18;
        if (switchTab) {
            this.switchToTab('record');
        }
        const inspector = this.getToolElement('record');
        if (inspector && typeof inspector.inspect === 'function') {
            inspector.inspect(id18);
            return;
        }
        if (switchTab || this.activeTab === 'record' || this.followActiveRecord) {
            this.invokeToolMethod('record', 'inspect', [id18], { activate: switchTab, loadIfMissing: true });
        } else {
            this._pendingRecordId = id18;
        }
    }

    get isInUtilityBar() {
        return Boolean(this._utilityId);
    }

    get isConsoleNavigation() {
        return Boolean(this._isConsoleNavigation);
    }

    get showFollowRecordToggle() {
        return !this.isInUtilityBar && !this.objectApiName;
    }

    get expandUtilityLabel() {
        return this.isUtilityExpanded ? 'Restore' : 'Expand';
    }

    get expandUtilityIcon() {
        return this.isUtilityExpanded ? 'utility:contract_alt' : 'utility:expand_alt';
    }

    get expandUtilityTitle() {
        return this.isUtilityExpanded
            ? 'Restore Utility Bar panel to default size'
            : 'Expand Utility Bar panel in-place (preserves all live state)';
    }

    get followRecordBtnClass() {
        return `follow-record-trigger header-icon-btn${this.followActiveRecord ? ' active' : ''}`;
    }

    get followRecordIconVariant() {
        return this.followActiveRecord ? '' : 'inverse';
    }

    get followRecordBtnLabel() {
        return this.followActiveRecord ? 'Follow Record: ON' : 'Follow Record: OFF';
    }

    get followRecordBtnTitle() {
        return this.followActiveRecord
            ? 'Following Record ID changes from the main Lightning window. Click to turn off.'
            : 'Follow Record ID changes from the main Lightning window automatically.';
    }

    preResolveFullWorkspaceUrl() {
        try {
            Promise.resolve(
                this[NavigationMixin.GenerateUrl]({
                    type: 'standard__navItemPage',
                    attributes: {
                        apiName: 'OrgCockpit'
                    }
                })
            )
                .then((url) => {
                    if (typeof url === 'string' && url) {
                        this._fullWorkspaceBaseUrl = url;
                    }
                })
                .catch(() => {});
        } catch {
            // Ignore GenerateUrl errors in unsupported contexts
        }
    }

    broadcastCurrentRecord(recordId, objectApiName = '', force = false) {
        if ((!this.isInUtilityBar && !this.objectApiName) || !isValidSalesforceId(recordId)) return;
        const id18 = to18CharId(recordId);
        if (!force && this._lastBroadcastRecordId === id18) {
            return;
        }
        this._lastBroadcastRecordId = id18;
        const orgId = (this.orgInfo && this.orgInfo.orgId) || 'default';
        const now = Date.now();
        broadcastActiveRecord(
            {
                orgId,
                recordId: id18,
                objectApiName: objectApiName || '',
                sourceInstanceId: this._instanceId
            },
            undefined,
            now
        );
        if (this._liveRecordChannel) {
            try {
                this._liveRecordChannel.postMessage({
                    recordId: id18,
                    objectApiName: objectApiName || '',
                    sourceInstanceId: this._instanceId,
                    orgId,
                    ts: now
                });
            } catch {
                // Ignore BroadcastChannel send errors
            }
        }
        if (this.bridgeReady && this._bridgeClient) {
            this.callBridge('BROADCAST_ACTIVE_RECORD', {
                recordId: id18,
                objectApiName: objectApiName || '',
                sourceInstanceId: this._instanceId
            }).catch(() => {});
        }
    }

    handleIncomingLiveRecord(payload) {
        if (!this.hasDevToolsAccess || this.isInUtilityBar || !this.followActiveRecord || !payload) {
            return;
        }
        if (payload.sourceInstanceId && payload.sourceInstanceId === this._instanceId) {
            return;
        }
        const orgId = (this.orgInfo && this.orgInfo.orgId) || 'default';
        const payloadOrg = typeof payload.orgId === 'string' && payload.orgId.trim() ? payload.orgId.trim() : 'default';
        if (orgId !== 'default' && payloadOrg !== 'default' && orgId !== payloadOrg) {
            return;
        }
        if (!isValidSalesforceId(payload.recordId)) {
            return;
        }
        const ts = Number(payload.ts) || 0;
        if (ts > 0 && ts < this._lastSyncedRecordTs) {
            return;
        }
        const id18 = to18CharId(payload.recordId);
        if (ts > 0) {
            this._lastSyncedRecordTs = ts;
        }
        if (this.activeRecordId && isSameRecord(this.activeRecordId, id18)) {
            return;
        }
        this.activeRecordId = id18;
        if (this.bridgeReady) {
            this.openRecordInInspector(id18, false);
        } else {
            this._pendingRecordId = id18;
            this.syncRecordInspectorInput(id18);
        }
        if (this.activeTab !== 'record') {
            this.showToast('Record Synced', `Loaded ${id18} in Record Inspector.`, 'info');
        }
    }

    handleWindowStorage(event) {
        if (!this.hasDevToolsAccess) return;
        if (
            event &&
            typeof event.key === 'string' &&
            (event.key === THEME_PREF_KEY || event.key.endsWith(THEME_PREF_KEY))
        ) {
            this.theme = event.newValue === 'dark' ? 'dark' : 'light';
            return;
        }
        if (this.isInUtilityBar || !this.followActiveRecord) return;
        const orgId = (this.orgInfo && this.orgInfo.orgId) || 'default';
        const parsed = parseLiveRecordSyncEvent(event, {
            orgId,
            selfInstanceId: this._instanceId
        });
        if (parsed) {
            this.handleIncomingLiveRecord({ ...parsed, orgId });
        }
    }

    handleWindowFocus() {
        if (!this.hasDevToolsAccess) return;
        this.theme = readThemePref();
        this.displayLocalTime = readLocalTimePref();
        if (this.isInUtilityBar || !this.followActiveRecord) return;
        this.syncLatestActiveRecord();
    }

    async syncLatestActiveRecord() {
        if (!this.hasDevToolsAccess || this.isInUtilityBar || !this.followActiveRecord) return;
        const orgId = (this.orgInfo && this.orgInfo.orgId) || 'default';
        const fromLocal = readLatestActiveRecord({ orgId, selfInstanceId: this._instanceId });
        if (fromLocal) {
            this.handleIncomingLiveRecord({ ...fromLocal, orgId });
        }
        if (this.bridgeReady && this._bridgeClient) {
            try {
                const fromBridge = await this.callBridge('GET_LATEST_ACTIVE_RECORD', {});
                if (fromBridge) {
                    this.handleIncomingLiveRecord(fromBridge);
                }
            } catch {
                // Ignore bridge sync pull failures
            }
        }
    }

    handleToggleFollowRecord() {
        const next = !this.followActiveRecord;
        this.followActiveRecord = next;
        writeFollowActiveRecordPref((this.orgInfo && this.orgInfo.orgId) || 'default', next);
        if (next) {
            this.syncLatestActiveRecord();
        }
        this.showToast(
            next ? 'Follow Active Record Enabled' : 'Follow Active Record Disabled',
            next
                ? 'This workspace will automatically sync to records opened in your main Lightning window.'
                : 'Automatic cross-window record sync paused.',
            'info'
        );
    }

    async captureDefaultUtilitySize() {
        if (!this._utilityId || this._hasCapturedDefaultUtilitySize) {
            return this._defaultUtilitySize;
        }
        if (this._captureUtilitySizePromise) {
            return this._captureUtilitySizePromise;
        }
        this._captureUtilitySizePromise = (async () => {
            try {
                const info = await getInfo(this._utilityId);
                const w = Number(info && (info.panelWidth !== undefined ? info.panelWidth : info.width));
                const h = Number(info && (info.panelHeight !== undefined ? info.panelHeight : info.height));
                if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
                    this._defaultUtilitySize = { width: Math.round(w), height: Math.round(h) };
                    this._hasCapturedDefaultUtilitySize = true;
                }
            } catch {
                // Keep fallback default dimensions if getInfo is unavailable
            } finally {
                this._captureUtilitySizePromise = null;
            }
            return this._defaultUtilitySize;
        })();
        return this._captureUtilitySizePromise;
    }

    async handleToggleUtilityExpand() {
        if (!this._utilityId) return;
        this.isPopOutMenuOpen = false;
        const transition = { durationMs: 220, timingFunction: 'ease', delayMs: 0 };

        if (!this.isUtilityExpanded) {
            await this.captureDefaultUtilitySize();
            const innerWidth = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 1440;
            const innerHeight = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 900;
            const target = computeExpandedPanelDimensions({
                innerWidth,
                innerHeight,
                defaultWidth: this._defaultUtilitySize.width,
                defaultHeight: this._defaultUtilitySize.height
            });
            try {
                await updatePanel(this._utilityId, {
                    width: target.width,
                    height: target.height,
                    widthTransition: transition,
                    heightTransition: transition
                });
                this.isUtilityExpanded = true;
            } catch (err) {
                this.showToast(
                    'Resize Unavailable',
                    (err && err.message) || 'Could not expand utility panel.',
                    'warning'
                );
            }
            return;
        }

        try {
            await updatePanel(this._utilityId, {
                width: this._defaultUtilitySize.width,
                height: this._defaultUtilitySize.height,
                widthTransition: transition,
                heightTransition: transition
            });
            this.isUtilityExpanded = false;
        } catch (err) {
            this.showToast('Resize Unavailable', (err && err.message) || 'Could not restore utility panel.', 'warning');
        }
    }

    handleTogglePopOutMenu() {
        this.isUserPopoverOpen = false;
        this.isOrgStatusPopoverOpen = false;
        this.isCommandPaletteOpen = false;
        this.isPopOutMenuOpen = !this.isPopOutMenuOpen;
    }

    handleClosePopOutMenu() {
        this.isPopOutMenuOpen = false;
    }

    captureWorkspaceSnapshot() {
        const recId = this.activeRecordId || this.recordId || '';
        const readSnapshot = (toolId) =>
            this.getToolElement(toolId)?.getWorkspaceSnapshot?.() || this._pendingToolSnapshots[toolId] || null;
        const recordInspector = readSnapshot('record');
        const soql = readSnapshot('soql');
        const dataImport = readSnapshot('import');
        const metadata = readSnapshot('metadata');
        const events = readSnapshot('events');
        const orgHealth = readSnapshot('health');

        return {
            activeTab: this.activeTab || 'record',
            quickJumpId: isValidSalesforceId(recId) ? to18CharId(recId) : '',
            isSafeMode: Boolean(this.isSafeMode),
            theme: this.theme,
            orgId: (this.orgInfo && this.orgInfo.orgId) || '',
            recordInspector,
            soql,
            dataImport,
            metadata,
            events,
            orgHealth,
            logs: {
                logFilterUserId: this.logFilterUserId || '',
                logFilterUserName: this.logFilterUserName || '',
                logListFilter: this.logListFilter || '',
                selectedLogId: this.selectedLogId || '',
                isLogSidebarCollapsed: Boolean(this.isLogSidebarCollapsed),
                localLogMetadata: this.localLogMetadata || null,
                localRawLogBody: this.localLogMetadata ? this.rawLogBody || '' : ''
            },
            users: {
                userSearchTerm: this.userSearchTerm || '',
                userActiveFilter: this.userActiveFilter || 'active',
                userTypeFilter: this.userTypeFilter || 'all',
                selectedUserId: (this.selectedUserRecord && this.selectedUserRecord.Id) || '',
                activeUserPermDrawer: this.activeUserPermDrawer || '',
                userTraceDurationMinutes: Number(this.userTraceDurationMinutes) || 30,
                selectedUserDebugLevelId: this.selectedUserDebugLevelId || ''
            }
        };
    }

    buildTransitionTarget(mode) {
        const snapshot = this.captureWorkspaceSnapshot();
        const isRunningImport = Boolean(snapshot.dataImport && snapshot.dataImport.isRunningImport);
        if (isRunningImport && mode === 'same_tab') {
            this.showToast(
                'Data Import In Progress',
                'Navigating this tab away would abort the running import. Use Expand or Separate Window instead.',
                'warning'
            );
            return null;
        }

        const { token, truncatedFields } = saveWorkspaceHandoff(snapshot);
        const recId = snapshot.quickJumpId;
        const params = {
            c__handoffId: token,
            c__tab: snapshot.activeTab,
            c__recordId: recId,
            c__detached: mode === 'same_tab' ? '' : '1'
        };
        const baseUrl = this._fullWorkspaceBaseUrl || '/lightning/n/OrgCockpit';
        const url = appendQueryParamsToUrl(baseUrl, params);

        return {
            token,
            url,
            params,
            truncatedFields,
            hasActiveStreams: Boolean(
                snapshot.events && snapshot.events.activeChannels && snapshot.events.activeChannels.length
            ),
            runningImportContinues: isRunningImport && mode !== 'same_tab'
        };
    }

    finalizeOriginAfterPopOut({ hasActiveStreams, truncatedFields, runningImportContinues }) {
        if (hasActiveStreams) {
            this.getToolElement('events')?.unsubscribeAll?.();
        }
        if (this._utilityId) {
            Promise.resolve(minimize(this._utilityId)).catch(() => {});
        }
        if (runningImportContinues) {
            this.showToast(
                'Import Continuing in Utility Bar',
                'Your active Data Import batch continues undisturbed in the original window.',
                'info'
            );
        } else if (Array.isArray(truncatedFields) && truncatedFields.length > 0) {
            this.showToast(
                'Workspace Transitioned',
                'Large local file/log text exceeded browser storage limits and was omitted from the handoff.',
                'info'
            );
        }
    }

    handlePopOutSeparateWindow() {
        this.isPopOutMenuOpen = false;
        const target = this.buildTransitionTarget('window');
        if (!target) return;
        if (typeof window === 'undefined' || typeof window.open !== 'function') return;

        const win = window.open(
            target.url,
            'orgcockpit_window',
            'popup=yes,width=1440,height=900,resizable=yes,scrollbars=yes'
        );
        if (!win) {
            this.showToast(
                'Popup Blocked',
                'Allow popups for Salesforce in your browser, or choose "Full Screen (This Tab)".',
                'warning'
            );
            return;
        }
        this.finalizeOriginAfterPopOut(target);
    }

    handlePopOutNewTab() {
        this.isPopOutMenuOpen = false;
        const target = this.buildTransitionTarget('new_tab');
        if (!target) return;
        if (typeof window === 'undefined' || typeof window.open !== 'function') return;

        const win = window.open(target.url, '_blank');
        if (!win) {
            this.showToast(
                'Popup Blocked',
                'Allow popups for Salesforce in your browser, or choose "Full Screen (This Tab)".',
                'warning'
            );
            return;
        }
        this.finalizeOriginAfterPopOut(target);
    }

    handlePopOutFullWorkspace() {
        this.isPopOutMenuOpen = false;
        const target = this.buildTransitionTarget('same_tab');
        if (!target) return;

        const state = {};
        if (target.params.c__recordId) state.c__recordId = target.params.c__recordId;
        if (target.params.c__tab) state.c__tab = target.params.c__tab;
        if (target.params.c__handoffId) state.c__handoffId = target.params.c__handoffId;

        this[NavigationMixin.Navigate]({
            type: 'standard__navItemPage',
            attributes: {
                apiName: 'OrgCockpit'
            },
            state
        });
        this.finalizeOriginAfterPopOut(target);
    }

    applyPendingHandoffUiState(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (typeof snapshot.activeTab === 'string' && VALID_TOOL_IDS.has(snapshot.activeTab)) {
            this.activeTab = snapshot.activeTab;
        }
        this.ensureToolLoaded(this.activeTab);
        if (typeof snapshot.isSafeMode === 'boolean') {
            this._handoffSafeMode = snapshot.isSafeMode;
            this.isSafeMode = snapshot.isSafeMode;
        }
        if (snapshot.theme === 'dark' || snapshot.theme === 'light') {
            this.theme = snapshot.theme;
        }
        if (snapshot.quickJumpId && isValidSalesforceId(snapshot.quickJumpId)) {
            const id18 = to18CharId(snapshot.quickJumpId);
            this.activeRecordId = id18;
            this._pendingRecordId = id18;
        }
        if (snapshot.logs && typeof snapshot.logs === 'object') {
            this.logFilterUserId = snapshot.logs.logFilterUserId || '';
            this.logFilterUserName = snapshot.logs.logFilterUserName || '';
            this.logListFilter = snapshot.logs.logListFilter || '';
            this.selectedLogId = snapshot.logs.selectedLogId || '';
            this.isLogSidebarCollapsed = Boolean(snapshot.logs.isLogSidebarCollapsed);
            if (snapshot.logs.localLogMetadata && snapshot.logs.localRawLogBody) {
                this.localLogMetadata = snapshot.logs.localLogMetadata;
                this.rawLogBody = snapshot.logs.localRawLogBody;
            }
        }
        if (snapshot.users && typeof snapshot.users === 'object') {
            this.userSearchTerm = snapshot.users.userSearchTerm || '';
            this.userActiveFilter = snapshot.users.userActiveFilter || 'active';
            this.userTypeFilter = snapshot.users.userTypeFilter || 'all';
            this.activeUserPermDrawer = snapshot.users.activeUserPermDrawer || '';
            if (Number.isFinite(Number(snapshot.users.userTraceDurationMinutes))) {
                this.userTraceDurationMinutes = Number(snapshot.users.userTraceDurationMinutes);
            }
            this.selectedUserDebugLevelId = snapshot.users.selectedUserDebugLevelId || '';
        }

        Promise.resolve().then(() => {
            this.restoreChildSnapshots(snapshot);
        });
    }

    restoreChildSnapshots(snapshot) {
        if (!snapshot || typeof snapshot !== 'object' || this._childSnapshotsRestored) return;
        this._childSnapshotsRestored = true;
        const snapshotMap = [
            ['record', snapshot.recordInspector],
            ['soql', snapshot.soql],
            ['import', snapshot.dataImport],
            ['metadata', snapshot.metadata],
            ['events', snapshot.events],
            ['health', snapshot.orgHealth]
        ];
        snapshotMap.forEach(([toolId, toolSnap]) => {
            if (!toolSnap) return;
            const el = this.getToolElement(toolId);
            if (el && typeof el.restoreWorkspaceSnapshot === 'function') {
                el.restoreWorkspaceSnapshot(toolSnap);
            } else {
                this._pendingToolSnapshots[toolId] = toolSnap;
            }
        });
        this.ensureToolLoaded(this.activeTab);
        if (
            snapshot.events &&
            Array.isArray(snapshot.events.activeChannels) &&
            snapshot.events.activeChannels.length > 0
        ) {
            this.ensureToolLoaded('events');
        }
        if (
            snapshot.orgHealth &&
            ((Array.isArray(snapshot.orgHealth.watchedJobIds) && snapshot.orgHealth.watchedJobIds.length > 0) ||
                Number(snapshot.orgHealth.autoRefreshSeconds) > 0)
        ) {
            this.ensureToolLoaded('health');
        }
    }

    applyPendingHandoffBridgeState() {
        const snapshot = this._pendingHandoffSnapshot;
        if (!snapshot) return;
        this._pendingHandoffSnapshot = null;

        if (this.isInUtilityBar) {
            return;
        }
        if (this._activeHandoffToken) {
            deleteWorkspaceHandoff(this._activeHandoffToken);
            this._activeHandoffToken = '';
        }

        Promise.resolve().then(() => {
            if (!this._childSnapshotsRestored) {
                this.restoreChildSnapshots(snapshot);
            }

            if (snapshot.quickJumpId && isValidSalesforceId(snapshot.quickJumpId)) {
                this.openRecordInInspector(snapshot.quickJumpId, false);
            }
            if (snapshot.logs) {
                if (this.activeTab === 'logs' || snapshot.logs.selectedLogId) {
                    this.handleRefreshDebugLogs();
                }
                if (snapshot.logs.selectedLogId && !snapshot.logs.localLogMetadata) {
                    this.loadDebugLogBody(snapshot.logs.selectedLogId);
                }
            }
            if (snapshot.users && (this.activeTab === 'users' || snapshot.users.selectedUserId)) {
                this.runUserSearch();
                this.ensureUserDebugLevelsLoaded();
                if (snapshot.users.selectedUserId) {
                    const targetUserId = snapshot.users.selectedUserId;
                    const drawer = snapshot.users.activeUserPermDrawer || '';
                    this.loadSelectedUser(targetUserId).then(() => {
                        if (drawer) {
                            this.activeUserPermDrawer = drawer;
                            this.refreshUserPermissions(targetUserId);
                            this.ensurePermCatalogLoaded(drawer);
                        }
                    });
                }
            }
        });
    }

    // Cross-tab child component event handlers
    handleRecordSelectedFromInspector(event) {
        const recId = event.detail && event.detail.recordId;
        if (!recId || !isValidSalesforceId(recId)) return;
        this.activeRecordId = to18CharId(recId);
    }

    handleInspectRecordEvent(event) {
        const targetId = event.detail && event.detail.recordId;
        if (!targetId || !isValidSalesforceId(targetId)) return;
        this.openRecordInInspector(targetId, true);
    }

    handleOpenCapturedLogEvent(event) {
        const detail = event.detail || {};
        const rawBody = detail.rawBody || '';
        if (!rawBody) return;
        this.logsError = '';
        this.selectedLogId = detail.logId || '';
        this.localLogMetadata = {
            id: detail.logId || 'sim_captured',
            fileName: `${detail.logId || 'dry_run_simulation'}.log`,
            title: detail.title || 'Dry-Run Simulation Log',
            userName: this.orgInfo.username || 'Current User',
            status: detail.status || 'Success',
            sizeKb: (rawBody.length / 1024).toFixed(1),
            formattedTime: new Date().toLocaleTimeString(),
            sourceLabel: detail.operation || 'Dry-Run Simulation'
        };
        this.rawLogBody = rawBody;
        this.switchToTab('logs');
    }

    async handleRecordsModified(event) {
        const detail = event.detail || {};
        const rawIds = Array.isArray(detail.recordIds) ? detail.recordIds : [];
        const recordIds = rawIds.map((id) => (isValidSalesforceId(id) ? to18CharId(id) : '')).filter(Boolean);
        if (recordIds.length === 0) return;

        if (
            detail.source !== 'inspector' &&
            this.activeRecordId &&
            recordIds.some((id) => isSameRecord(id, this.activeRecordId))
        ) {
            const inspector = this.getToolElement('record');
            if (
                inspector &&
                (this.activeTab === 'record' ||
                    isSameRecord(inspector.getWorkspaceSnapshot?.()?.recordId, this.activeRecordId))
            ) {
                inspector.inspect(this.activeRecordId, true);
            }
        }

        if (this._isConsoleNavigation) {
            await this.refreshMatchingConsoleTabs(recordIds);
        }
    }

    async refreshMatchingConsoleTabs(recordIds) {
        if (!this._isConsoleNavigation || !Array.isArray(recordIds) || recordIds.length === 0) return;
        try {
            const allTabs = await getAllTabInfo();
            const matchedTabIds = findMatchingConsoleTabIds(allTabs, recordIds);
            if (matchedTabIds.length === 0) return;
            await Promise.allSettled(matchedTabIds.map((tabId) => refreshTab(tabId, { includeAllSubtabs: false })));
        } catch {
            // Ignore workspace tab refresh failures outside console or on restricted tabs
        }
    }

    async getConsoleRecordTabs() {
        if (!this._isConsoleNavigation) return [];
        try {
            const allTabs = await getAllTabInfo();
            return extractConsoleRecordTabs(allTabs);
        } catch {
            return [];
        }
    }

    async handleOpenConsoleSubtab(event) {
        const detail = event.detail || {};
        const rawId = detail.recordId;
        if (!rawId || !isValidSalesforceId(rawId)) return;
        const id18 = to18CharId(rawId);
        const label = typeof detail.label === 'string' ? detail.label.trim() : '';

        if (this._isConsoleNavigation) {
            try {
                let parentTabId = '';
                const focused = await getFocusedTabInfo();
                if (focused) {
                    parentTabId = focused.isSubtab ? focused.parentTabId || '' : focused.tabId || '';
                }
                if (!parentTabId && this._enclosingTabId) {
                    parentTabId = this._enclosingTabId;
                }
                if (!parentTabId) {
                    const allTabs = await getAllTabInfo();
                    if (Array.isArray(allTabs) && allTabs.length > 0 && allTabs[0].tabId) {
                        parentTabId = allTabs[0].tabId;
                    }
                }
                const subtabOpts = { recordId: id18, focus: true };
                if (label) {
                    subtabOpts.label = label;
                }
                if (parentTabId) {
                    await openSubtab(parentTabId, subtabOpts);
                } else {
                    await openTab(subtabOpts);
                }
                return;
            } catch {
                // Fall back to standard NavigationMixin below if console subtab creation fails
            }
        }

        this[NavigationMixin.Navigate]({
            type: 'standard__recordPage',
            attributes: {
                recordId: id18,
                actionName: 'view'
            }
        });
    }

    handleOpenQueryEvent(event) {
        const query = event.detail && event.detail.query;
        if (!query) return;
        this.invokeToolMethod('soql', 'openQuery', [query, { autoExecute: false }], { activate: true });
    }

    handleSendToImportEvent(event) {
        const detail = event.detail || {};
        this.invokeToolMethod('import', 'loadExternalImport', [detail], { activate: true });
    }

    handleOpenImportFromMetadataEvent(event) {
        const objectName = event.detail && event.detail.objectName;
        if (!objectName) return;
        this.invokeToolMethod('import', 'selectObject', [objectName], { activate: true });
    }

    handleOpenEventsFromMetadataEvent(event) {
        const detail = event.detail || {};
        this.invokeToolMethod('events', 'openChannel', [detail], { activate: true });
    }

    handleOpenMetadataFromEvents(event) {
        const objectName = event.detail && event.detail.objectName;
        if (!objectName) return;
        this.invokeToolMethod('metadata', 'selectObject', [objectName], { activate: true });
    }

    handleEventStreamStatusChange(event) {
        const detail = event.detail || {};
        this.eventStreamStatus = {
            activeSubscriptionCount: detail.activeSubscriptionCount || 0,
            totalEventCount: detail.totalEventCount || 0,
            queuedCount: detail.queuedCount || 0,
            isPaused: Boolean(detail.isPaused)
        };
    }

    handleOrgHealthStatusChange(event) {
        const detail = event.detail || {};
        this.orgHealthStatus = {
            warningCount: detail.warningCount || 0,
            criticalCount: detail.criticalCount || 0,
            alertCount: detail.alertCount || 0,
            activeAsyncCount: detail.activeAsyncCount || 0,
            failedAsyncCount: detail.failedAsyncCount || 0,
            healthStatus: detail.healthStatus || 'healthy'
        };
    }

    // =========================================================================
    // PROACTIVE UTILITY BAR TELEMETRY
    // =========================================================================

    get hasTelemetryAlerts() {
        return this.telemetryAlerts.length > 0;
    }

    get latestTelemetryAlert() {
        return this.telemetryAlerts.length > 0 ? this.telemetryAlerts[0] : null;
    }

    get telemetryAlertCount() {
        return this.telemetryAlerts.length;
    }

    get telemetryAlertBannerClass() {
        const latest = this.latestTelemetryAlert;
        const sev = latest && latest.severity === 'warning' ? 'warning' : 'error';
        return `telemetry-alert-banner ${sev}`;
    }

    get telemetryAlertOpenLabel() {
        const latest = this.latestTelemetryAlert;
        if (!latest) return 'Open';
        if (latest.source === 'logs') return 'Open Log';
        if (latest.source === 'health') return 'Open Job';
        if (latest.source === 'events') return 'Open Events';
        return 'Open';
    }

    get exceptionWatchToggleLabel() {
        return this.isExceptionLogWatchEnabled ? 'Watch Exceptions: ON' : 'Watch Exceptions: OFF';
    }

    get exceptionWatchToggleVariant() {
        return this.isExceptionLogWatchEnabled ? 'brand' : 'neutral';
    }

    pushTelemetryAlert(alert) {
        if (!alert || !alert.id) return;
        this.telemetryAlerts = upsertTelemetryAlert(this.telemetryAlerts, alert);
        this.syncUtilityBarTelemetry();
    }

    async syncUtilityBarTelemetry() {
        if (!this._utilityId || typeof updateUtility !== 'function') return;
        try {
            const attrs = computeUtilityBarAttrs(this.telemetryAlerts);
            await updateUtility(this._utilityId, attrs);
        } catch {
            // Ignore utility bar telemetry update failures outside utility context
        }
    }

    handleStreamErrorTelemetry(event) {
        const detail = event.detail || {};
        const channel = detail.channel || '';
        const source = detail.source || 'emp';
        const msg = detail.message || 'Streaming error occurred.';
        const idSuffix = detail.eventId || channel || source;
        this.pushTelemetryAlert({
            id: `stream_${source}_${idSuffix}`,
            source: 'events',
            severity: source === 'cdc_gap' ? 'warning' : 'error',
            title: source === 'cdc_gap' ? 'CDC Gap Event' : 'Event Stream Error',
            message: channel ? `${channel}: ${msg}` : msg,
            channel,
            ts: Date.now()
        });
    }

    handleWatchedJobFailedTelemetry(event) {
        const detail = event.detail || {};
        const jobId = detail.jobId || '';
        if (!jobId) return;
        const className = detail.className || 'AsyncApexJob';
        const status = detail.status || 'Failed';
        const ext = detail.extendedStatus ? ` — ${detail.extendedStatus}` : '';
        this.pushTelemetryAlert({
            id: `job_${jobId}`,
            source: 'health',
            severity: 'error',
            title: `Watched Job ${status}`,
            message: `${className} (${jobId})${ext}`,
            jobId,
            ts: Date.now()
        });
    }

    handleToggleExceptionLogWatch() {
        this.isExceptionLogWatchEnabled = !this.isExceptionLogWatchEnabled;
        this.syncExceptionLogWatcher();
        if (this.isExceptionLogWatchEnabled && this.bridgeReady) {
            this.checkMyExceptionLogs();
        }
    }

    syncExceptionLogWatcher() {
        if (this._exceptionLogPollTimer) {
            clearInterval(this._exceptionLogPollTimer);
            this._exceptionLogPollTimer = null;
        }
        if (!this.isExceptionLogWatchEnabled || !this.bridgeReady) {
            return;
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._exceptionLogPollTimer = setInterval(() => {
            this.checkMyExceptionLogs();
        }, EXCEPTION_LOG_POLL_INTERVAL_MS);
    }

    @api
    async checkMyExceptionLogs() {
        if (!this.bridgeReady || !this.isExceptionLogWatchEnabled) return;
        const currentUserId = this.orgInfo.userId || USER_ID;
        if (!currentUserId) return;
        const q =
            'SELECT Id, LogUserId, LogUser.Name, Operation, Status, LogLength, StartTime ' +
            `FROM ApexLog WHERE LogUserId = '${escapeSoqlLiteral(currentUserId)}' ORDER BY StartTime DESC LIMIT 10`;
        try {
            const res = await this.restRequest(`/tooling/query/?q=${encodeURIComponent(q)}`, 'GET', null, 'json', {
                cancelKey: 'telemetry_exception_logs'
            });
            const records = (res && res.body && res.body.records) || [];
            this.processExceptionLogsForTelemetry(records, {
                seedOnly: !this._hasSeededExceptionLogBaseline
            });
        } catch {
            // Ignore transient background ApexLog polling errors
        }
    }

    processExceptionLogsForTelemetry(records, { seedOnly = false } = {}) {
        const list = Array.isArray(records) ? records : [];
        const currentUserId = this.orgInfo.userId || USER_ID;
        const myLogs = list.filter((rec) => {
            if (!rec || !rec.Id) return false;
            return !rec.LogUserId || !currentUserId || isSameRecord(rec.LogUserId, currentUserId);
        });

        if (seedOnly || !this._hasSeededExceptionLogBaseline) {
            myLogs.forEach((rec) => {
                this._seenExceptionLogIds.add(to18CharId(rec.Id) || rec.Id);
            });
            this._hasSeededExceptionLogBaseline = true;
            return;
        }

        myLogs.forEach((rec) => {
            const id18 = to18CharId(rec.Id) || rec.Id;
            if (this._seenExceptionLogIds.has(id18)) return;
            this._seenExceptionLogIds.add(id18);
            if (isUnhandledExceptionLog(rec)) {
                this.pushTelemetryAlert({
                    id: `log_${id18}`,
                    source: 'logs',
                    severity: 'error',
                    title: 'Unhandled Apex Exception',
                    message: `${rec.Operation || 'Apex Execution'} — ${rec.Status}`,
                    logId: id18,
                    ts: Date.now()
                });
            }
        });
    }

    handleOpenLatestTelemetryAlert() {
        const alert = this.latestTelemetryAlert;
        if (!alert) return;

        this.telemetryAlerts = this.telemetryAlerts.filter((a) => a.id !== alert.id);
        this.syncUtilityBarTelemetry();

        if (alert.source === 'logs') {
            this.switchToTab('logs');
            if (alert.logId && this.bridgeReady) {
                this.loadDebugLogBody(alert.logId);
            }
        } else if (alert.source === 'health') {
            this.invokeToolMethod('health', 'focusAsyncJob', [alert.jobId], { activate: true });
        } else if (alert.source === 'events') {
            this.switchToTab('events');
        }
    }

    handleDismissAllTelemetryAlerts() {
        this.telemetryAlerts = [];
        this.syncUtilityBarTelemetry();
    }

    handleQueriesUpdated(event) {
        const { savedQueries, queryHistory } = event.detail || {};
        if (Array.isArray(savedQueries)) {
            this.paletteSavedQueries = savedQueries;
        }
        if (Array.isArray(queryHistory)) {
            this.paletteQueryHistory = queryHistory;
        }
    }

    // =========================================================================
    // GLOBAL COMMAND PALETTE
    // =========================================================================

    getUserSearchCacheKey(term, { activeFilter = 'active', userTypeFilter = 'all', limit = 25 } = {}) {
        return `${activeFilter}|${userTypeFilter}|${limit}|${String(term || '')
            .trim()
            .toLowerCase()}`;
    }

    readTimedCache(cacheMap, key, ttlMs) {
        const entry = cacheMap.get(key);
        if (!entry) return null;
        if (Date.now() - entry.ts > ttlMs) {
            cacheMap.delete(key);
            return null;
        }
        return entry.value;
    }

    writeTimedCache(cacheMap, key, value, maxSize) {
        if (cacheMap.has(key)) {
            cacheMap.delete(key);
        }
        cacheMap.set(key, { ts: Date.now(), value });
        if (cacheMap.size > maxSize) {
            const oldestKey = cacheMap.keys().next().value;
            if (oldestKey !== undefined) {
                cacheMap.delete(oldestKey);
            }
        }
    }

    invalidateUserCaches(userId = '') {
        this._userSearchCache.clear();
        if (userId) {
            const id18 = to18CharId(userId) || String(userId).trim();
            this._userContextCache.delete(id18);
        } else {
            this._userContextCache.clear();
        }
    }

    get commandPaletteUsers() {
        if (!this.isCommandPaletteOpen) return [];
        const currentUserId = this.orgInfo.userId || USER_ID;
        const orgId = this.orgInfo.orgId || '';
        const vfOrigin = this.orgInfo.vfOrigin || '';
        const cache = this._paletteUsersCache;
        if (
            cache &&
            cache.userSearchResults === this.userSearchResults &&
            cache.paletteUserResults === this.paletteUserResults &&
            cache.currentUserId === currentUserId &&
            cache.orgId === orgId &&
            cache.vfOrigin === vfOrigin
        ) {
            return cache.result;
        }

        const merged = new Map();
        [...this.userSearchResults, ...this.paletteUserResults].forEach((u) => {
            if (u && u.id && !merged.has(u.id)) {
                merged.set(u.id, u);
            }
        });
        const currentOrigin = typeof window !== 'undefined' && window.location ? window.location.origin : '';

        const result = Array.from(merged.values()).map((u) => {
            const eligibility = evaluateLoginAsEligibility({
                user: {
                    Id: u.id,
                    IsActive: u.isActive !== false,
                    UserType: u.userType || 'Standard',
                    ContactId: u.contactId || ''
                },
                currentUserId,
                orgId,
                networks: []
            });
            const urls = buildUserUrls({
                userId: u.id,
                orgId,
                currentOrigin,
                vfOrigin
            });
            return {
                ...u,
                canLoginAs: Boolean(eligibility.canLoginAs && !eligibility.isPortalUser && urls.loginAsUrl),
                loginAsUrl: urls.loginAsUrl || ''
            };
        });

        this._paletteUsersCache = {
            userSearchResults: this.userSearchResults,
            paletteUserResults: this.paletteUserResults,
            currentUserId,
            orgId,
            vfOrigin,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    handleOpenCommandPalette() {
        this.isUserPopoverOpen = false;
        this.isOrgStatusPopoverOpen = false;
        this.isPopOutMenuOpen = false;
        if (
            !this.getToolElement('soql') &&
            (this.paletteSavedQueries.length === 0 || this.paletteQueryHistory.length === 0)
        ) {
            const stored = readStoredSoqlQueries();
            if (this.paletteSavedQueries.length === 0 && stored.savedQueries.length > 0) {
                this.paletteSavedQueries = stored.savedQueries;
            }
            if (this.paletteQueryHistory.length === 0 && stored.queryHistory.length > 0) {
                this.paletteQueryHistory = stored.queryHistory;
            }
        }
        this.isCommandPaletteOpen = true;
        this.ensureCommandPaletteLoaded();
        if (this.bridgeReady && this.allObjectsList.length === 0) {
            this.loadGlobalObjectsCatalog();
        }
    }

    handleCloseCommandPalette() {
        this.isCommandPaletteOpen = false;
    }

    async handleCommandPaletteUserSearch(event) {
        const term = (event.detail && event.detail.searchTerm) || '';
        if (!this.bridgeReady || !term) return;

        const searchOpts = { activeFilter: 'active', userTypeFilter: 'all', limit: 10 };
        const cacheKey = this.getUserSearchCacheKey(term, searchOpts);
        const cached = this.readTimedCache(this._userSearchCache, cacheKey, 30 * 1000);
        if (cached) {
            this.paletteUserResults = cached;
            this.isSearchingPaletteUsers = false;
            return;
        }

        const seq = ++this._paletteUserSearchSeq;
        this.isSearchingPaletteUsers = true;
        try {
            const results = await searchUsers(this.boundRestRequest, term, {
                ...searchOpts,
                cancelKey: 'palette_user_search'
            });
            this.writeTimedCache(this._userSearchCache, cacheKey, results, 50);
            if (seq === this._paletteUserSearchSeq) {
                this.paletteUserResults = results;
            }
        } catch (err) {
            if (err && err.isAborted) return;
            // Ignore background palette user search failures
        } finally {
            if (seq === this._paletteUserSearchSeq) {
                this.isSearchingPaletteUsers = false;
            }
        }
    }

    async handleCommandPaletteRecordSearch(event) {
        const term = ((event.detail && event.detail.searchTerm) || '').trim();
        if (!this.bridgeReady || term.length < 2) return;

        const cacheKey = `rec|${term.toLowerCase()}`;
        const cached = this.readTimedCache(this._recordSearchCache, cacheKey, 30 * 1000);
        if (cached) {
            this.paletteRecordResults = cached;
            this.isSearchingPaletteRecords = false;
            return;
        }

        if (this.allObjectsList.length === 0) {
            await this.loadGlobalObjectsCatalog();
        }

        const availableQueryables =
            this.allObjectsList.length > 0
                ? new Set(this.allObjectsList.filter((o) => o && o.queryable).map((o) => o.name))
                : null;
        let sobjects = GLOBAL_SEARCH_SOBJECTS.filter((s) => !availableQueryables || availableQueryables.has(s.name));
        if (sobjects.length === 0) {
            sobjects = GLOBAL_SEARCH_SOBJECTS.slice(0, 5);
        }

        const seenNames = new Set(sobjects.map((s) => s.name));
        const activePrefix = this.activeRecordId ? this.activeRecordId.slice(0, 3) : '';
        const activeObjName =
            this.wiredObjectApiName || (activePrefix && this.keyPrefixToObjectMap[activePrefix]) || '';
        const customSearchables = this.allObjectsList
            .filter(
                (o) =>
                    o &&
                    o.custom &&
                    o.queryable &&
                    o.searchable !== false &&
                    o.name &&
                    o.name.endsWith('__c') &&
                    !seenNames.has(o.name)
            )
            .sort((a, b) => {
                if (a.name === activeObjName && b.name !== activeObjName) return -1;
                if (b.name === activeObjName && a.name !== activeObjName) return 1;
                return 0;
            })
            .slice(0, 25);
        customSearchables.forEach((o) => {
            seenNames.add(o.name);
            sobjects.push({ name: o.name, fields: ['Id', 'Name'] });
        });

        const seq = ++this._paletteRecordSearchSeq;
        this.isSearchingPaletteRecords = true;
        try {
            const res = await this.restRequest(
                '/parameterizedSearch/',
                'POST',
                {
                    q: term,
                    in: 'ALL',
                    overallLimit: 12,
                    sobjects: sobjects.map((s) => ({ name: s.name, fields: s.fields }))
                },
                'json',
                { cancelKey: 'palette_record_search' }
            );
            const rawRecords =
                (res && res.body && Array.isArray(res.body.searchRecords) && res.body.searchRecords) || [];
            const normalized = rawRecords
                .filter((r) => r && r.Id)
                .map((r) => {
                    const objectName = (r.attributes && r.attributes.type) || 'Record';
                    const title = r.Name || r.CaseNumber || r.ContractNumber || r.OrderNumber || r.Subject || r.Id;
                    const subtitle = [
                        r.Subject,
                        r.Email,
                        r.StageName,
                        r.Company,
                        r.Type,
                        r.Status,
                        r.ProductCode,
                        r.SerialNumber
                    ]
                        .filter((v) => v && v !== title)
                        .join(' • ');
                    return {
                        id: to18CharId(r.Id) || r.Id,
                        objectName,
                        title,
                        subtitle,
                        searchTerm: term.toLowerCase()
                    };
                });
            this.writeTimedCache(this._recordSearchCache, cacheKey, normalized, 50);
            if (seq === this._paletteRecordSearchSeq) {
                this.paletteRecordResults = normalized;
            }
        } catch (err) {
            if (err && err.isAborted) return;
            // Ignore background global record search failures
        } finally {
            if (seq === this._paletteRecordSearchSeq) {
                this.isSearchingPaletteRecords = false;
            }
        }
    }

    async handleCommandPaletteExecute(event) {
        const cmd = event.detail || {};
        this.isCommandPaletteOpen = false;

        switch (cmd.type) {
            case 'toggle-theme':
                this.handleToggleTheme();
                break;
            case 'toggle-local-time':
                this.handleToggleLocalTime();
                break;
            case 'inspect-record':
                this.openRecordInInspector(cmd.recordId, true);
                break;
            case 'copy-id':
                this.copyToClipboard(cmd.recordId, '18-character Record ID copied!');
                break;
            case 'query-record': {
                let obj = cmd.objectName;
                if (!obj && cmd.recordId && this.bridgeReady) {
                    obj = await this.resolveObjectNameFromId(cmd.recordId);
                }
                const targetObj = obj || 'Account';
                this.invokeToolMethod(
                    'soql',
                    'openQuery',
                    [
                        `SELECT Id, CreatedDate, LastModifiedDate FROM ${targetObj} WHERE Id = '${cmd.recordId}'`,
                        { autoExecute: true }
                    ],
                    { activate: true }
                );
                break;
            }
            case 'switch-tab':
                this.switchToTab(cmd.tab);
                break;
            case 'toggle-rail':
                this.handleToggleRail();
                break;
            case 'toggle-safe-mode':
                this.handleToggleSafeMode();
                break;
            case 'enable-my-trace':
                this.handleEnableMyTraceFlag();
                break;
            case 'refresh-logs':
                this.switchToTab('logs');
                if (this.bridgeReady) {
                    this.handleRefreshDebugLogs();
                }
                break;
            case 'open-quick-users':
                this.handleToggleUserPopover();
                break;
            case 'toggle-utility-expand':
                this.handleToggleUtilityExpand();
                break;
            case 'pop-out-window':
                this.handlePopOutSeparateWindow();
                break;
            case 'pop-out-new-tab':
                this.handlePopOutNewTab();
                break;
            case 'pop-out-tab':
                this.handlePopOutFullWorkspace();
                break;
            case 'run-saved-query':
                this.invokeToolMethod('soql', 'openQuery', [cmd.query, { autoExecute: true }], { activate: true });
                break;
            case 'login-as-user':
                if (cmd.loginAsUrl && typeof window !== 'undefined' && typeof window.open === 'function') {
                    window.open(cmd.loginAsUrl, '_blank', 'noopener,noreferrer');
                }
                break;
            case 'select-user':
                this.switchToTab('users');
                this.loadSelectedUser(cmd.userId);
                break;
            case 'open-metadata':
                this.invokeToolMethod('metadata', 'selectObject', [cmd.objectName], { activate: true });
                break;
            case 'query-object':
                this.invokeToolMethod(
                    'soql',
                    'openQuery',
                    [`SELECT Id, Name, CreatedDate FROM ${cmd.objectName} LIMIT 50`, { autoExecute: true }],
                    { activate: true }
                );
                break;
            case 'import-object':
                this.invokeToolMethod('import', 'selectObject', [cmd.objectName], { activate: true });
                break;
            case 'open-events':
                this.invokeToolMethod(
                    'events',
                    'openChannel',
                    [
                        {
                            channel: cmd.channel || '',
                            channelType: cmd.channelType || '',
                            openPublisher: Boolean(cmd.openPublisher),
                            eventApiName: cmd.eventApiName || ''
                        }
                    ],
                    { activate: true }
                );
                break;
            case 'open-health':
                this.invokeToolMethod('health', 'openSection', [cmd.section || 'limits'], { activate: true });
                break;
            case 'diff-console-tabs':
                this.invokeToolMethod('record', 'openConsoleTabsDiff', [], { activate: true });
                break;
            default:
                break;
        }
    }

    // =========================================================================
    // TAB 5: DEBUG LOGS & USER TRACE FLAG MANAGER
    // =========================================================================

    async handleRefreshDebugLogs() {
        this.isLoadingLogs = true;
        this.logsError = '';
        try {
            const whereClause = this.logFilterUserId
                ? ` WHERE LogUserId = '${escapeSoqlLiteral(this.logFilterUserId)}'`
                : '';
            const q =
                'SELECT Id, LogUserId, LogUser.Name, Operation, Application, Status, LogLength, DurationMilliseconds, StartTime ' +
                `FROM ApexLog${whereClause} ORDER BY StartTime DESC LIMIT 50`;
            const res = await this.restRequest(`/tooling/query/?q=${encodeURIComponent(q)}`);
            const records = (res && res.body && res.body.records) || [];
            this.debugLogs = records.map((r) => ({
                Id: r.Id,
                Operation: r.Operation || 'Execution',
                Status: r.Status || 'Success',
                userName: (r.LogUser && r.LogUser.Name) || 'User',
                sizeKb: ((r.LogLength || 0) / 1024).toFixed(1),
                startTime: r.StartTime || '',
                formattedTime: r.StartTime
                    ? formatDateTimeForDisplay(r.StartTime, this.displayLocalTime, {
                          timeOnly: true,
                          fallbackFormat: 'utc'
                      })
                    : ''
            }));
            if (this.isExceptionLogWatchEnabled) {
                this.processExceptionLogsForTelemetry(records, {
                    seedOnly: !this._hasSeededExceptionLogBaseline
                });
            }
        } catch (err) {
            this.logsError = err.message || String(err);
        } finally {
            this.isLoadingLogs = false;
        }
    }

    handleClearLogUserFilter() {
        this.logFilterUserId = '';
        this.logFilterUserName = '';
        if (this.bridgeReady) {
            this.handleRefreshDebugLogs();
        }
    }

    handleLogListFilterChange(event) {
        this.logListFilter = event.target.value;
    }

    get filteredDebugLogs() {
        const cache = this._filteredDebugLogsCache;
        if (
            cache &&
            cache.debugLogs === this.debugLogs &&
            cache.logListFilter === this.logListFilter &&
            cache.selectedLogId === this.selectedLogId &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const q = (this.logListFilter || '').trim().toLowerCase();
        const result = this.debugLogs
            .filter((lg) => {
                if (!q) return true;
                return (
                    lg.Operation.toLowerCase().includes(q) ||
                    lg.userName.toLowerCase().includes(q) ||
                    lg.Status.toLowerCase().includes(q)
                );
            })
            .map((lg) => ({
                ...lg,
                formattedTime: lg.startTime
                    ? formatDateTimeForDisplay(lg.startTime, this.displayLocalTime, {
                          timeOnly: true,
                          fallbackFormat: 'utc'
                      })
                    : lg.formattedTime,
                itemClass: `sidebar-item ${lg.Id === this.selectedLogId ? 'selected' : ''}`
            }));
        this._filteredDebugLogsCache = {
            debugLogs: this.debugLogs,
            logListFilter: this.logListFilter,
            selectedLogId: this.selectedLogId,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    get showLogSidebar() {
        return !this.isLogSidebarCollapsed;
    }

    get logsSplitLayoutClass() {
        return `split-layout ${this.isLogSidebarCollapsed ? 'sidebar-collapsed' : ''}`;
    }

    get logSidebarToggleLabel() {
        return this.isLogSidebarCollapsed ? 'Show Log List' : 'Hide Log List';
    }

    get activeLogMetadata() {
        if (this.localLogMetadata) {
            return this.localLogMetadata;
        }
        const selected = this.debugLogs.find((lg) => lg.Id === this.selectedLogId);
        if (!selected) return null;
        return {
            id: selected.Id,
            title: selected.Operation || 'Apex Execution',
            userName: selected.userName,
            status: selected.Status,
            sizeKb: selected.sizeKb,
            formattedTime: selected.formattedTime,
            sourceLabel: 'Org ApexLog'
        };
    }

    get logImportMenuItems() {
        return [
            { id: 'upload-log', label: 'Upload .log File', iconName: 'utility:upload' },
            { id: 'paste-log', label: 'Paste Raw Log', iconName: 'utility:paste' }
        ];
    }

    handleLogImportMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'upload-log') {
            this.handleTriggerLogFileUpload();
        } else if (actionId === 'paste-log') {
            this.handleToggleLogPasteDrawer();
        }
    }

    handleToggleLogSidebar() {
        this.isLogSidebarCollapsed = !this.isLogSidebarCollapsed;
    }

    handleTriggerLogFileUpload() {
        const fileInput = this.template.querySelector('.log-file-input');
        if (fileInput) {
            fileInput.click();
        }
    }

    handleLogFileChange(event) {
        const file = event.target.files && event.target.files[0];
        event.target.value = '';
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            const text = typeof reader.result === 'string' ? reader.result : '';
            this.selectedLogId = '';
            this.logsError = '';
            this.showLogPasteDrawer = false;
            this.localLogMetadata = {
                id: 'local_file',
                fileName: file.name,
                title: file.name,
                userName: 'Local File',
                status: 'Local',
                sizeKb: (file.size / 1024).toFixed(1),
                formattedTime: new Date().toLocaleTimeString(),
                sourceLabel: 'Uploaded .log'
            };
            this.rawLogBody = text;
        };
        reader.onerror = () => {
            this.showToast('File Read Failed', `Could not read "${file.name}".`, 'error');
        };
        reader.readAsText(file);
    }

    handleToggleLogPasteDrawer() {
        this.showLogPasteDrawer = !this.showLogPasteDrawer;
    }

    handlePastedLogDraftChange(event) {
        this.pastedLogDraft = event.target.value || '';
    }

    handleLoadPastedLog() {
        const text = (this.pastedLogDraft || '').trim();
        if (!text) {
            this.showToast('Empty Log', 'Please paste Salesforce debug log text before visualising.', 'warning');
            return;
        }
        this.selectedLogId = '';
        this.logsError = '';
        this.showLogPasteDrawer = false;
        this.localLogMetadata = {
            id: 'local_pasted',
            fileName: 'pasted_apex_debug.log',
            title: 'Pasted Debug Log',
            userName: 'Local Input',
            status: 'Local',
            sizeKb: (text.length / 1024).toFixed(1),
            formattedTime: new Date().toLocaleTimeString(),
            sourceLabel: 'Pasted Text'
        };
        this.rawLogBody = this.pastedLogDraft;
    }

    async handleSelectDebugLog(event) {
        const logId = event.currentTarget.dataset.id;
        if (!logId) return;
        await this.loadDebugLogBody(logId);
    }

    async loadDebugLogBody(logId) {
        if (!logId) return;
        this.selectedLogId = logId;
        this.localLogMetadata = null;
        this.logsError = '';
        this.isLoadingLogBody = true;
        try {
            const res = await this.restRequest(
                `/tooling/sobjects/ApexLog/${encodeURIComponent(logId)}/Body`,
                'GET',
                null,
                'text'
            );
            if (this.selectedLogId === logId) {
                this.rawLogBody = (res && res.body) || '';
            }
        } catch (err) {
            if (this.selectedLogId === logId) {
                this.rawLogBody = '';
                this.logsError = 'Error fetching log body: ' + (err.message || String(err));
            }
        } finally {
            if (this.selectedLogId === logId) {
                this.isLoadingLogBody = false;
            }
        }
    }

    handleDownloadLogFile() {
        if (!this.rawLogBody) return;
        const fileName =
            this.localLogMetadata && this.localLogMetadata.fileName
                ? this.localLogMetadata.fileName
                : this.selectedLogId
                  ? `ApexLog_${this.selectedLogId}.log`
                  : 'ApexLog.log';
        this.downloadFile(fileName, this.rawLogBody);
    }

    async handleEnableMyTraceFlag() {
        this.isLoadingLogs = true;
        this.logsError = '';
        try {
            const targetUserId = this.orgInfo.userId || USER_ID;
            const result = await enableUserTraceFlag(this.boundRestRequest, targetUserId, {
                durationMinutes: 30
            });
            this.traceFlagStatusMessage = `Active until ${result.activeUntil.toLocaleTimeString()}`;
            this.invalidateUserCaches(targetUserId);
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, targetUserId)) {
                this.selectedUserTraceFlag = result.traceFlagSummary;
            }
            this.showToast(
                'Debug Trace Flag Enabled',
                `USER_DEBUG active until ${result.activeUntil.toLocaleTimeString()}.`,
                'success'
            );
        } catch (err) {
            this.logsError = 'Could not enable TraceFlag: ' + (err.message || String(err));
            this.showToast('TraceFlag Error', this.logsError, 'error');
        } finally {
            this.isLoadingLogs = false;
        }
    }

    get isLogsActionBusy() {
        return this.isLoadingLogs || this.isDeletingLogs;
    }

    get isDeleteAllLogsDisabled() {
        return this.isLoadingLogs || this.isDeletingLogs || !this.bridgeReady || this.isSafeMode;
    }

    get deleteAllLogsLabel() {
        if (this.isDeletingLogs) {
            return this.deleteLogsProgress || 'Deleting...';
        }
        if (this.logFilterUserId) {
            return 'Delete User Logs';
        }
        return 'Delete All Logs';
    }

    get deleteAllLogsTitle() {
        if (this.isSafeMode) {
            return 'Read-Only Safe Mode is active. Unlock Safe Mode in the header to delete debug logs.';
        }
        if (this.logFilterUserId) {
            return `Delete all Apex debug logs for ${this.logFilterUserName || 'filtered user'}`;
        }
        return 'Delete all Apex debug logs in this org';
    }

    async handleDeleteAllDebugLogs() {
        if (this.isDeletingLogs || !this.bridgeReady) {
            return;
        }
        if (this.isSafeMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header before deleting debug logs.',
                'warning'
            );
            return;
        }

        this.isDeletingLogs = true;
        this.deleteLogsProgress = 'Counting logs...';
        this.logsError = '';

        try {
            const logIds = await fetchAllApexLogIds(this.boundRestRequest, {
                userId: this.logFilterUserId
            });
            if (logIds.length === 0) {
                this.debugLogs = [];
                if (!this.localLogMetadata) {
                    this.selectedLogId = '';
                    this.rawLogBody = '';
                }
                this.showToast('No Debug Logs Found', 'There are no Apex debug logs to delete.', 'info');
                return;
            }

            const scopeLabel = this.logFilterUserId ? `for ${this.logFilterUserName || this.logFilterUserId}` : '';
            const allowed = await this.confirmWriteOperation({
                operationType: 'logs_delete_all',
                objectName: 'ApexLog',
                recordCount: logIds.length,
                scopeLabel
            });
            if (!allowed) {
                return;
            }

            this.deleteLogsProgress = `Deleting 0 / ${logIds.length}...`;
            const summary = await deleteApexLogsInBatches(this.boundRestRequest, logIds, {
                onProgress: ({ processed, total }) => {
                    this.deleteLogsProgress = `Deleting ${processed} / ${total}...`;
                }
            });

            const deletedSet = new Set(logIds);
            if (this.selectedLogId && !this.localLogMetadata && deletedSet.has(this.selectedLogId)) {
                this.selectedLogId = '';
                this.rawLogBody = '';
            }
            deletedSet.forEach((id) => this._seenExceptionLogIds.delete(id));

            if (summary.failed === 0) {
                this.showToast('Debug Logs Deleted', `Deleted ${summary.deleted} debug log(s).`, 'success');
            } else if (summary.deleted > 0) {
                const detail = summary.errors[0] || 'Some logs could not be deleted.';
                this.logsError = detail;
                this.showToast(
                    'Partially Deleted Logs',
                    `Deleted ${summary.deleted} of ${summary.total} log(s). ${summary.failed} failed: ${detail}`,
                    'warning'
                );
            } else {
                const detail = summary.errors[0] || 'Unable to delete debug logs.';
                this.logsError = detail;
                this.showToast('Delete Logs Failed', detail, 'error');
            }

            await this.handleRefreshDebugLogs();
        } catch (err) {
            const msg = 'Error deleting debug logs: ' + (err.message || String(err));
            this.logsError = msg;
            this.showToast('Delete Logs Failed', msg, 'error');
        } finally {
            this.isDeletingLogs = false;
            this.deleteLogsProgress = '';
        }
    }

    // =========================================================================
    // TAB 6 & HEADER POPOVER: USER QUICK SEARCH & ACTIONS
    // =========================================================================

    handleToggleUserPopover() {
        this.isCommandPaletteOpen = false;
        this.isOrgStatusPopoverOpen = false;
        this.isPopOutMenuOpen = false;
        this.isUserPopoverOpen = !this.isUserPopoverOpen;
        if (this.isUserPopoverOpen) {
            this.ensureToolLoaded('users').then(() => {
                if (this.isUserPopoverOpen) {
                    this.getToolElement('quick-users')?.focusSearch?.();
                }
            });
            if (this.bridgeReady) {
                if (this.userSearchResults.length === 0) {
                    this.runUserSearch();
                }
                this.ensureUserDebugLevelsLoaded();
            }
        }
    }

    handleCloseUserPopover() {
        this.isUserPopoverOpen = false;
    }

    handleExpandUsersTab() {
        this.switchToTab('users');
    }

    async ensureUserDebugLevelsLoaded() {
        if (!this.bridgeReady || this.userDebugLevels.length > 0) return;
        try {
            this.userDebugLevels = await loadDebugLevels(this.boundRestRequest);
        } catch {
            // Ignore optional DebugLevel catalog load errors
        }
    }

    handleUserSearch(event) {
        const detail = event.detail || {};
        if (detail.searchTerm !== undefined) {
            this.userSearchTerm = detail.searchTerm;
        }
        if (detail.activeFilter !== undefined) {
            this.userActiveFilter = detail.activeFilter;
        }
        if (detail.userTypeFilter !== undefined) {
            this.userTypeFilter = detail.userTypeFilter;
        }
        this.runUserSearch();
    }

    applyUserSearchResults(results) {
        this.userSearchResults = results;
        if (results.length === 1) {
            const onlyId = results[0].id;
            if (!this.selectedUserRecord || !isSameRecord(this.selectedUserRecord.Id, onlyId)) {
                this.loadSelectedUser(onlyId);
            }
        } else if (!this.selectedUserRecord && results.length > 0) {
            const currentUserId = this.orgInfo.userId || USER_ID;
            const preferred = results.find((u) => isSameRecord(u.id, currentUserId)) || results[0];
            this.loadSelectedUser(preferred.id);
        }
    }

    async runUserSearch() {
        if (!this.bridgeReady) return;
        const searchOpts = {
            activeFilter: this.userActiveFilter,
            userTypeFilter: this.userTypeFilter,
            limit: 25
        };
        const cacheKey = this.getUserSearchCacheKey(this.userSearchTerm, searchOpts);
        const cached = this.readTimedCache(this._userSearchCache, cacheKey, 30 * 1000);
        if (cached) {
            this.userSearchError = '';
            this.isSearchingUsers = false;
            this.applyUserSearchResults(cached);
            return;
        }

        const seq = ++this._userSearchSeq;
        this.isSearchingUsers = true;
        this.userSearchError = '';
        try {
            const results = await searchUsers(this.boundRestRequest, this.userSearchTerm, {
                ...searchOpts,
                cancelKey: 'user_search'
            });
            this.writeTimedCache(this._userSearchCache, cacheKey, results, 50);
            if (seq !== this._userSearchSeq) return;
            this.applyUserSearchResults(results);
        } catch (err) {
            if (err && err.isAborted) return;
            if (seq === this._userSearchSeq) {
                this.userSearchError = err.message || String(err);
            }
        } finally {
            if (seq === this._userSearchSeq) {
                this.isSearchingUsers = false;
            }
        }
    }

    handleSelectUser(event) {
        const userId = event.detail && event.detail.userId;
        if (!userId) return;
        this.loadSelectedUser(userId);
    }

    applySelectedUserContext(ctx) {
        this.selectedUserRecord = ctx.user;
        this.selectedUserLogin = ctx.userLogin;
        this.selectedUserFreezeSupported = ctx.freezeSupported;
        this.selectedUserNetworks = ctx.userNetworks;
        this.selectedUserNetworkId =
            ctx.userNetworks && ctx.userNetworks.length > 0 ? ctx.userNetworks[0].networkId : '';
        this.selectedUserTraceFlag = ctx.traceFlagSummary;
        this.selectedUserDebugModeUnsupported = ctx.debugModeUnsupported;
    }

    async loadSelectedUser(userId) {
        if (!this.bridgeReady || !userId) return;
        const seq = ++this._userDetailSeq;
        this.userActionError = '';
        this.userPermsError = '';
        this.activeUserPermDrawer = '';
        this.userPermSets = [];
        this.userPermSetGroups = [];
        this.selectedUserNetworkId = '';

        const id18 = to18CharId(userId) || String(userId).trim();
        const cachedCtx = this.readTimedCache(this._userContextCache, id18, 15 * 1000);
        if (cachedCtx) {
            this.isLoadingUserDetail = false;
            this.applySelectedUserContext(cachedCtx);
            return;
        }

        const userHint =
            this.userSearchResults.find((u) => isSameRecord(u.id, id18)) ||
            this.paletteUserResults.find((u) => isSameRecord(u.id, id18)) ||
            null;

        this.isLoadingUserDetail = true;
        try {
            const ctx = await loadUserContext(this.boundRestRequest, userId, {
                userHint,
                skipDebugModeField: this._orgDebugModeUnsupported
            });
            if (ctx.debugModeUnsupported) {
                this._orgDebugModeUnsupported = true;
            }
            this.writeTimedCache(this._userContextCache, id18, ctx, 30);
            if (seq !== this._userDetailSeq) return;
            this.applySelectedUserContext(ctx);
        } catch (err) {
            if (seq === this._userDetailSeq) {
                this.userActionError = err.message || String(err);
            }
        } finally {
            if (seq === this._userDetailSeq) {
                this.isLoadingUserDetail = false;
            }
        }
    }

    handleSelectUserNetwork(event) {
        this.selectedUserNetworkId = (event.detail && event.detail.networkId) || '';
    }

    handleUserTraceDurationChange(event) {
        const minutes = Number(event.detail && event.detail.durationMinutes);
        if (Number.isFinite(minutes) && minutes >= 1) {
            this.userTraceDurationMinutes = minutes;
        }
    }

    handleUserDebugLevelChange(event) {
        this.selectedUserDebugLevelId = (event.detail && event.detail.debugLevelId) || '';
    }

    async handleEnableUserLogs(event) {
        const { userId, durationMinutes, debugLevelId } = event.detail || {};
        if (!userId) return;
        this.userActionInProgress = 'logs';
        this.userActionError = '';
        try {
            const result = await enableUserTraceFlag(this.boundRestRequest, userId, {
                durationMinutes: durationMinutes || this.userTraceDurationMinutes,
                debugLevelId: debugLevelId || this.selectedUserDebugLevelId || null
            });
            this.invalidateUserCaches(userId);
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, userId)) {
                this.selectedUserTraceFlag = result.traceFlagSummary;
            }
            const currentUserId = this.orgInfo.userId || USER_ID;
            if (isSameRecord(userId, currentUserId)) {
                this.traceFlagStatusMessage = `Active until ${result.activeUntil.toLocaleTimeString()}`;
            }
            this.showToast(
                'Debug Trace Flag Enabled',
                `USER_DEBUG active until ${result.activeUntil.toLocaleTimeString()}.`,
                'success'
            );
        } catch (err) {
            this.userActionError = 'Could not enable TraceFlag: ' + (err.message || String(err));
            this.showToast('TraceFlag Error', this.userActionError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleDisableUserLogs(event) {
        const { userId } = event.detail || {};
        if (!userId) return;
        this.userActionInProgress = 'logs';
        this.userActionError = '';
        try {
            const result = await disableUserTraceFlags(this.boundRestRequest, userId);
            this.invalidateUserCaches(userId);
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, userId)) {
                this.selectedUserTraceFlag = result.traceFlagSummary;
            }
            const currentUserId = this.orgInfo.userId || USER_ID;
            if (isSameRecord(userId, currentUserId)) {
                this.traceFlagStatusMessage = '';
            }
            this.showToast(
                'Debug Trace Flag Disabled',
                `Removed ${result.deletedCount} active USER_DEBUG TraceFlag(s).`,
                'info'
            );
        } catch (err) {
            this.userActionError = 'Could not disable TraceFlag: ' + (err.message || String(err));
            this.showToast('TraceFlag Error', this.userActionError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleToggleUserDebugMode(event) {
        if (this.isSafeMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to modify users.', 'warning');
            return;
        }
        const { userId, enabled } = event.detail || {};
        if (!userId) return;
        if (this.isProductionOrg) {
            const allowed = await this.confirmWriteOperation({
                operationType: 'user_update',
                objectName: 'User',
                recordCount: 1
            });
            if (!allowed) return;
        }
        this.userActionInProgress = 'debug';
        this.userActionError = '';
        try {
            await setUserDebugMode(this.boundRestRequest, userId, enabled);
            this.invalidateUserCaches(userId);
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, userId)) {
                this.selectedUserRecord = {
                    ...this.selectedUserRecord,
                    UserPreferencesUserDebugModePref: Boolean(enabled)
                };
            }
            this.showToast(
                enabled ? 'Debug Mode Enabled' : 'Debug Mode Disabled',
                `Lightning Component Debug Mode ${enabled ? 'enabled' : 'disabled'} for ${
                    (this.selectedUserRecord && this.selectedUserRecord.Name) || userId
                }.`,
                'success'
            );
        } catch (err) {
            this.userActionError = err.message || String(err);
            this.showToast('Debug Mode Error', this.userActionError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleResetUserPassword(event) {
        if (this.isSafeMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header to reset passwords.',
                'warning'
            );
            return;
        }
        const { userId } = event.detail || {};
        if (!userId) return;
        this.userActionInProgress = 'reset';
        this.userActionError = '';
        try {
            await resetUserPassword(this.boundRestRequest, userId);
            const target =
                (this.selectedUserRecord && (this.selectedUserRecord.Email || this.selectedUserRecord.Username)) ||
                userId;
            this.showToast('Password Reset Sent', `Password reset email triggered for ${target}.`, 'success');
        } catch (err) {
            this.userActionError = err.message || String(err);
            this.showToast('Password Reset Failed', this.userActionError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleToggleUserFreeze(event) {
        if (this.isSafeMode) {
            this.showToast('Safe Mode Active', 'Unlock Read-Only Safe Mode in the header to freeze users.', 'warning');
            return;
        }
        const { userId, userLoginId, isFrozen } = event.detail || {};
        if (!userLoginId) return;
        this.userActionInProgress = 'freeze';
        this.userActionError = '';
        try {
            await setUserFrozen(this.boundRestRequest, userLoginId, isFrozen);
            this.invalidateUserCaches(userId);
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, userId) && this.selectedUserLogin) {
                this.selectedUserLogin = {
                    ...this.selectedUserLogin,
                    IsFrozen: Boolean(isFrozen)
                };
            }
            this.showToast(
                isFrozen ? 'User Frozen' : 'User Unfrozen',
                `${(this.selectedUserRecord && this.selectedUserRecord.Name) || userId} login ${
                    isFrozen ? 'frozen' : 'unfrozen'
                }.`,
                'success'
            );
        } catch (err) {
            this.userActionError = err.message || String(err);
            this.showToast('Freeze Error', this.userActionError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleOpenUserPermDrawer(event) {
        const drawer = (event.detail && event.detail.drawer) || '';
        this.activeUserPermDrawer = drawer;
        this.userPermsError = '';
        if (!drawer || !this.selectedUserRecord || !this.bridgeReady) {
            return;
        }
        const targetUserId = this.selectedUserRecord.Id;
        await Promise.all([this.refreshUserPermissions(targetUserId), this.ensurePermCatalogLoaded(drawer)]);
    }

    async refreshUserPermissions(userId) {
        if (!this.bridgeReady || !userId) return;
        const seq = ++this._userPermSeq;
        this.isLoadingUserPerms = true;
        this.userPermsError = '';
        try {
            const { permSets, permSetGroups } = await loadUserPermissions(this.boundRestRequest, userId);
            if (seq !== this._userPermSeq) return;
            if (this.selectedUserRecord && isSameRecord(this.selectedUserRecord.Id, userId)) {
                this.userPermSets = permSets;
                this.userPermSetGroups = permSetGroups;
            }
        } catch (err) {
            if (seq === this._userPermSeq) {
                this.userPermsError = err.message || String(err);
            }
        } finally {
            if (seq === this._userPermSeq) {
                this.isLoadingUserPerms = false;
            }
        }
    }

    async ensurePermCatalogLoaded(drawer) {
        if (!this.bridgeReady) return;
        try {
            if (drawer === 'pset' && this.availablePermSets.length === 0) {
                this.availablePermSets = await loadAvailablePermSets(this.boundRestRequest);
            } else if (drawer === 'psetg' && this.availablePermSetGroups.length === 0) {
                this.availablePermSetGroups = await loadAvailablePermSetGroups(this.boundRestRequest);
            }
        } catch (err) {
            this.userPermsError = err.message || String(err);
        }
    }

    async handleAssignUserPerm(event) {
        if (this.isSafeMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header to assign permissions.',
                'warning'
            );
            return;
        }
        const { userId, type, targetId } = event.detail || {};
        if (!userId || !targetId) return;
        if (this.isProductionOrg) {
            const allowed = await this.confirmWriteOperation({
                operationType: 'user_update',
                objectName: 'PermissionSetAssignment',
                recordCount: 1
            });
            if (!allowed) return;
        }
        this.userActionInProgress = 'perm';
        this.userPermsError = '';
        try {
            if (type === 'psetg') {
                await assignPermissionSetGroup(this.boundRestRequest, userId, targetId);
            } else {
                await assignPermissionSet(this.boundRestRequest, userId, targetId);
            }
            await this.refreshUserPermissions(userId);
            this.showToast('Permission Assigned', 'Assignment saved successfully.', 'success');
        } catch (err) {
            this.userPermsError = err.message || String(err);
            this.showToast('Assignment Failed', this.userPermsError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    async handleRemoveUserPerm(event) {
        if (this.isSafeMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header to remove permissions.',
                'warning'
            );
            return;
        }
        const { userId, assignmentId, label } = event.detail || {};
        if (!userId || !assignmentId) return;
        if (this.isProductionOrg) {
            const allowed = await this.confirmWriteOperation({
                operationType: 'user_update',
                objectName: 'PermissionSetAssignment',
                recordCount: 1
            });
            if (!allowed) return;
        }
        this.userActionInProgress = 'perm';
        this.userPermsError = '';
        try {
            await removePermissionSetAssignment(this.boundRestRequest, assignmentId);
            await this.refreshUserPermissions(userId);
            this.showToast('Assignment Removed', `Removed ${label || 'assignment'}.`, 'success');
        } catch (err) {
            this.userPermsError = err.message || String(err);
            this.showToast('Removal Failed', this.userPermsError, 'error');
        } finally {
            this.userActionInProgress = '';
        }
    }

    handleCopyFromUserActions(event) {
        const { text, message } = event.detail || {};
        if (!text) return;
        this.copyToClipboard(text, message || 'Copied to clipboard!');
    }

    handleInspectUserRecord(event) {
        const recordId = event.detail && event.detail.recordId;
        if (!recordId || !isValidSalesforceId(recordId)) return;
        this.isUserPopoverOpen = false;
        this.openRecordInInspector(recordId, true);
    }

    handleViewUserLogs(event) {
        const { userId, userName } = event.detail || {};
        if (!userId) return;
        this.logFilterUserId = to18CharId(userId) || userId;
        this.logFilterUserName = userName || this.logFilterUserId;
        this.logListFilter = '';
        this.switchToTab('logs');
        if (this.bridgeReady) {
            this.handleRefreshDebugLogs();
        }
    }

    // =========================================================================
    // SHARED UTILITIES
    // =========================================================================

    copyToClipboard(text, toastMessage) {
        copyTextToClipboard(text).then(() => {
            this.showToast('Copied', toastMessage, 'success');
        });
    }

    downloadFile(fileName, content) {
        const result = downloadTextFile(fileName, content);
        if (result.ok) {
            this.showToast('Download Started', `Downloading ${fileName}`, 'success');
        } else {
            this.showToast(
                'Download Failed',
                result.error || 'Browser blocked file download. Use Copy instead.',
                'error'
            );
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
