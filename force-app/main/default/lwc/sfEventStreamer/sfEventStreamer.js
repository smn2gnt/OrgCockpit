import { LightningElement, api, track } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { subscribe, unsubscribe, onError, isEmpEnabled } from 'lightning/empApi';
import { copyTextToClipboard, downloadTextFile, formatDateTimeForDisplay } from 'c/orgCockpitService';
import {
    MAX_STREAM_BUFFER,
    buildPublishPayload,
    buildPublisherFieldsFromDescribe,
    classifyChannel,
    compilePayloadFilter,
    createInitialFormValues,
    extractChannelCatalog,
    extractEventObjectName,
    formatDateOnly,
    formatDateTimeLocal,
    formatEmpError,
    generateSampleValuesForFields,
    hydrateFormValuesFromPayload,
    isEmpContextFallbackError,
    isTransientEmpReconnectError,
    normalizeChannelPath,
    normalizeEmpMessage,
    validateFilterExpression
} from './eventStreamHelper';
import { computeEventDiff } from './eventDiffEngine';

const CATEGORY_TABS = [
    { key: 'platform_event', label: 'Platform Events (/event/)' },
    { key: 'cdc', label: 'Change Data Capture (/data/)' },
    { key: 'pushtopic', label: 'PushTopics (/topic/)' },
    { key: 'generic', label: 'Custom Channel' }
];

const CHANGE_TYPE_FILTERS = [
    { key: 'all', label: 'All Types' },
    { key: 'CREATE', label: 'CREATE' },
    { key: 'UPDATE', label: 'UPDATE' },
    { key: 'DELETE', label: 'DELETE' },
    { key: 'UNDELETE', label: 'UNDELETE' },
    { key: 'PUBLISHED', label: 'PUBLISHED' },
    { key: 'GAP', label: 'GAP / OVERFLOW' }
];

const SYSTEM_PAYLOAD_FIELDS = new Set(['attributes', 'ReplayId', 'EventUuid', 'CreatedDate', 'CreatedById']);

export default class SfEventStreamer extends LightningElement {
    _bridgeReady = false;
    _isActiveTab = false;
    _getObjectsCatalogFn = null;
    _objectsCatalogVersion = 0;
    _lastCatalogSource = null;
    _allObjectsList = [];
    _enabledCdcEntities = [];
    _pushTopics = [];
    _auxLoaded = false;
    _isDisconnected = false;
    _seq = 0;
    _pubHistorySeq = 0;
    _describeSeq = 0;
    _empInitialized = false;
    _empInitPromise = null;
    _pendingSubscribeChannels = new Set();
    _pendingRestoreChannels = [];
    _filteredEventsCache = null;

    @api readOnlyMode = false;
    @api displayLocalTime = false;
    @api isProduction = false;
    @api restRequestFn;
    @api getObjectDescribeFn;
    @api confirmWriteFn;
    @api cometdSubscribeFn;
    @api cometdUnsubscribeFn;
    @api cometdDisconnectFn;

    @api
    get bridgeReady() {
        return this._bridgeReady;
    }
    set bridgeReady(val) {
        const next = Boolean(val);
        const becameReady = next && !this._bridgeReady;
        this._bridgeReady = next;
        if (becameReady) {
            this.maybeLoadAuxiliaryCatalog();
            this.maybeLoadPublishDescribe();
            this.maybeResumePendingSubscriptions();
        }
    }

    @api
    get isActiveTab() {
        return this._isActiveTab;
    }
    set isActiveTab(val) {
        const next = Boolean(val);
        const becameActive = next && !this._isActiveTab;
        this._isActiveTab = next;
        if (becameActive) {
            this.ensureEmpApiInitialized();
            this.maybeLoadAuxiliaryCatalog();
            this.maybeLoadPublishDescribe();
        }
    }

    @api
    get getObjectsCatalogFn() {
        return this._getObjectsCatalogFn;
    }
    set getObjectsCatalogFn(fn) {
        this._getObjectsCatalogFn = fn;
        this.syncCatalogFromProvider();
    }

    @api
    get objectsCatalogVersion() {
        return this._objectsCatalogVersion;
    }
    set objectsCatalogVersion(val) {
        this._objectsCatalogVersion = val || 0;
        this.syncCatalogFromProvider();
    }

    syncCatalogFromProvider() {
        if (typeof this._getObjectsCatalogFn !== 'function') return;
        const list = this._getObjectsCatalogFn();
        const nextList = Array.isArray(list) ? list : [];
        if (nextList === this._lastCatalogSource && this._allObjectsList.length === nextList.length) {
            return;
        }
        this._lastCatalogSource = nextList;
        this._allObjectsList = nextList;
        this.rebuildCatalog();
    }

    @api
    get allObjectsList() {
        return this._allObjectsList;
    }
    set allObjectsList(val) {
        if (typeof this._getObjectsCatalogFn === 'function') {
            return;
        }
        this._allObjectsList = Array.isArray(val) ? val : [];
        this.rebuildCatalog();
    }

    // EMP API Status & Transport
    empEnabled = true;
    empStatusChecked = false;
    empErrorMessage = '';
    streamingTransport = 'empApi';

    // Catalog & Subscription Controls
    @track catalog = extractChannelCatalog([], [], []);
    channelCategory = 'platform_event';
    catalogSearchTerm = '';
    selectedCatalogChannel = '';
    channelInput = '';
    replayMode = '-1';
    customReplayId = '';
    isLoadingCatalog = false;
    isSubscribing = false;
    @track activeSubscriptions = [];

    // Live Stream & Buffering
    @track events = [];
    @track queuedEvents = [];
    isPaused = false;
    selectedEventId = '';
    inspectorScope = 'payload';

    // Filters
    filterQuery = '';
    filterUseRegex = false;
    filterChannel = 'all';
    filterChangeType = 'all';

    // Right Workbench & JSON Diff
    rightPanelTab = 'inspector';
    diffLeftEventId = '';
    diffRightEventId = '';
    diffScope = 'payload';
    diffChangedOnly = false;
    diffViewMode = 'table';

    // Publish Event Composer
    publishEventName = '';
    @track publishDescribe = null;
    isLoadingPublishDescribe = false;
    publishDescribeError = '';
    @track publisherFields = [];
    @track publishFormValues = {};
    @track publishTouchedFields = {};
    publisherMode = 'form';
    publishRawJson = '{}';
    publishRawJsonError = '';
    @track publishValidationErrors = [];
    isPublishing = false;
    @track publishResult = null;
    @track publishHistory = [];

    // =========================================================================
    // LIFECYCLE
    // =========================================================================

    connectedCallback() {
        this._isDisconnected = false;
        if (this._isActiveTab) {
            this.ensureEmpApiInitialized();
        }
        this.rebuildCatalog();
    }

    disconnectedCallback() {
        this._isDisconnected = true;
        this.unsubscribeAll();
    }

    renderedCallback() {
        if (this.isPublisherJsonMode) {
            const rawEditor = this.template.querySelector('textarea.raw-json-editor');
            if (rawEditor && rawEditor.value !== this.publishRawJson) {
                rawEditor.value = this.publishRawJson;
            }
        } else if (this.isPublisherFormMode) {
            const textareas = this.template.querySelectorAll('textarea.pub-textarea');
            textareas.forEach((ta) => {
                const fname = ta.dataset && ta.dataset.field;
                if (!fname) return;
                const val = this.publishFormValues[fname];
                const strVal = val === null || val === undefined ? '' : String(val);
                if (ta.value !== strVal) {
                    ta.value = strVal;
                }
            });
        }
    }

    ensureEmpApiInitialized() {
        if (this._empInitialized) return Promise.resolve();
        if (this._empInitPromise) return this._empInitPromise;
        this._empInitPromise = this.initEmpApi().finally(() => {
            this._empInitialized = true;
            this._empInitPromise = null;
        });
        return this._empInitPromise;
    }

    hasActiveOrPendingEmpSubscriptions() {
        return (
            this._pendingSubscribeChannels.size > 0 ||
            this.activeSubscriptions.some((sub) => sub && sub.transport !== 'bridge_cometd')
        );
    }

    async initEmpApi() {
        try {
            if (typeof onError === 'function') {
                Promise.resolve(
                    onError((error) => {
                        if (this._isDisconnected) return;
                        if (!this.hasActiveOrPendingEmpSubscriptions()) return;
                        if (isTransientEmpReconnectError(error)) return;
                        const formatted = formatEmpError(error);
                        this.empErrorMessage = formatted;
                        this.emitStreamError({ message: formatted, source: 'emp' });
                    })
                ).catch(() => {});
            }
            if (typeof isEmpEnabled === 'function') {
                const enabled = await isEmpEnabled();
                if (!this._isDisconnected) {
                    this.empEnabled = enabled !== false;
                    this.empStatusChecked = true;
                }
            }
        } catch (err) {
            if (!this._isDisconnected) {
                this.empErrorMessage = formatEmpError(err);
            }
        }
    }

    // =========================================================================
    // PUBLIC API METHODS
    // =========================================================================

    @api
    receiveBridgeEvent(rawMessage) {
        const ch = (rawMessage && rawMessage.channel) || '';
        this.handleIncomingEmpMessage(ch, rawMessage);
    }

    @api
    receiveBridgeError(error) {
        if (this._isDisconnected || isTransientEmpReconnectError(error)) return;
        const formatted = formatEmpError(error);
        this.empErrorMessage = formatted;
        this.emitStreamError({ message: formatted, source: 'bridge_cometd' });
    }

    @api
    openChannel({ channel = '', channelType = '', openPublisher = false, eventApiName = '' } = {}) {
        const cleanEventName = (eventApiName || extractEventObjectName(channel) || '').trim();
        const resolvedChannel = (channel || (cleanEventName ? `/event/${cleanEventName}` : '')).trim();
        const resolvedCategory =
            channelType || (resolvedChannel ? classifyChannel(resolvedChannel) : 'platform_event') || 'platform_event';

        this.channelCategory = resolvedCategory;
        if (resolvedChannel) {
            this.selectedCatalogChannel = resolvedChannel;
            this.channelInput = resolvedChannel;
        }

        if (cleanEventName) {
            this.publishEventName = cleanEventName;
            this.loadPublishEventDescribe(cleanEventName);
        }

        if (openPublisher) {
            this.rightPanelTab = 'publisher';
        }
    }

    @api
    async unsubscribeAll() {
        this._pendingSubscribeChannels.clear();
        const subs = [...this.activeSubscriptions];
        this.activeSubscriptions = [];
        this.emitStreamStatus();
        if (subs.length === 0) return;

        const hasBridgeSubs = subs.some((item) => item && item.transport === 'bridge_cometd');
        const tasks = subs
            .filter((item) => item && item.transport !== 'bridge_cometd' && item.subscription)
            .map((item) => unsubscribe(item.subscription, () => {}));

        if (hasBridgeSubs && typeof this.cometdDisconnectFn === 'function') {
            tasks.push(this.cometdDisconnectFn());
        }

        await Promise.allSettled(tasks);
    }

    @api
    getWorkspaceSnapshot() {
        return {
            channelCategory: this.channelCategory || 'platform_event',
            catalogSearchTerm: this.catalogSearchTerm || '',
            selectedCatalogChannel: this.selectedCatalogChannel || '',
            channelInput: this.channelInput || '',
            replayMode: this.replayMode || '-1',
            customReplayId: this.customReplayId || '',
            filterQuery: this.filterQuery || '',
            filterUseRegex: Boolean(this.filterUseRegex),
            filterChannel: this.filterChannel || 'all',
            filterChangeType: this.filterChangeType || 'all',
            rightPanelTab: this.rightPanelTab || 'inspector',
            publishEventName: this.publishEventName || '',
            publisherMode: this.publisherMode || 'form',
            publishRawJson: this.publishRawJson || '{}',
            activeChannels: this.activeSubscriptions.map((s) => ({
                channel: s.channel,
                replayId: s.replayId
            }))
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (typeof snapshot.channelCategory === 'string' && snapshot.channelCategory) {
            this.channelCategory = snapshot.channelCategory;
        }
        if (typeof snapshot.catalogSearchTerm === 'string') {
            this.catalogSearchTerm = snapshot.catalogSearchTerm;
        }
        if (typeof snapshot.selectedCatalogChannel === 'string') {
            this.selectedCatalogChannel = snapshot.selectedCatalogChannel;
        }
        if (typeof snapshot.channelInput === 'string') {
            this.channelInput = snapshot.channelInput;
        }
        if (typeof snapshot.replayMode === 'string' && snapshot.replayMode) {
            this.replayMode = snapshot.replayMode;
        }
        if (typeof snapshot.customReplayId === 'string') {
            this.customReplayId = snapshot.customReplayId;
        }
        if (typeof snapshot.filterQuery === 'string') {
            this.filterQuery = snapshot.filterQuery;
        }
        if (typeof snapshot.filterUseRegex === 'boolean') {
            this.filterUseRegex = snapshot.filterUseRegex;
        }
        if (typeof snapshot.filterChannel === 'string' && snapshot.filterChannel) {
            this.filterChannel = snapshot.filterChannel;
        }
        if (typeof snapshot.filterChangeType === 'string' && snapshot.filterChangeType) {
            this.filterChangeType = snapshot.filterChangeType;
        }
        if (typeof snapshot.rightPanelTab === 'string' && snapshot.rightPanelTab) {
            this.rightPanelTab = snapshot.rightPanelTab;
        }
        if (typeof snapshot.publishEventName === 'string' && snapshot.publishEventName) {
            this.publishEventName = snapshot.publishEventName;
        }
        if (typeof snapshot.publisherMode === 'string' && snapshot.publisherMode) {
            this.publisherMode = snapshot.publisherMode;
        }
        if (typeof snapshot.publishRawJson === 'string' && snapshot.publishRawJson) {
            this.publishRawJson = snapshot.publishRawJson;
        }
        if (Array.isArray(snapshot.activeChannels) && snapshot.activeChannels.length > 0) {
            this._pendingRestoreChannels = snapshot.activeChannels
                .filter((c) => c && typeof c.channel === 'string' && c.channel.trim())
                .map((c) => ({
                    channel: c.channel.trim(),
                    replayId: Number.isInteger(Number(c.replayId)) ? Number(c.replayId) : -1
                }));
            this.maybeResumePendingSubscriptions();
        }
        this.maybeLoadPublishDescribe();
    }

    maybeResumePendingSubscriptions() {
        if (!this._bridgeReady || this._isDisconnected || !this._pendingRestoreChannels.length) {
            return;
        }
        const pending = [...this._pendingRestoreChannels];
        this._pendingRestoreChannels = [];
        pending.forEach((item) => {
            if (
                !this.activeSubscriptions.some((s) => s.channel === item.channel) &&
                !this._pendingSubscribeChannels.has(item.channel)
            ) {
                this.subscribeToChannel(item.channel, item.replayId);
            }
        });
    }

    // =========================================================================
    // CATALOG DISCOVERY
    // =========================================================================

    rebuildCatalog() {
        this.catalog = extractChannelCatalog(this._allObjectsList, this._enabledCdcEntities, this._pushTopics);

        if (!this.channelInput) {
            const items = this.rawChannelsForCategory;
            if (items.length > 0) {
                this.selectedCatalogChannel = items[0].channel;
                this.channelInput = items[0].channel;
            }
        }

        if (!this.publishEventName && this.catalog.publishableEvents.length > 0) {
            this.publishEventName = this.catalog.publishableEvents[0].name;
            this.maybeLoadPublishDescribe();
        }
    }

    async maybeLoadAuxiliaryCatalog(force = false) {
        if (!this._bridgeReady || typeof this.restRequestFn !== 'function') return;
        if (!force && (!this._isActiveTab || this._auxLoaded)) return;

        this.isLoadingCatalog = true;
        try {
            const ptQuery =
                'SELECT Id, Name, Query, ApiVersion, IsActive, NotifyForOperationCreate, ' +
                'NotifyForOperationUpdate, NotifyForOperationUndelete, NotifyForOperationDelete, NotifyForFields ' +
                'FROM PushTopic ORDER BY Name LIMIT 200';
            const cdcMemberQuery = 'SELECT Id, SelectedEntity FROM PlatformEventChannelMember LIMIT 200';

            const [ptRes, cdcRes] = await Promise.allSettled([
                this.restRequestFn(`/query/?q=${encodeURIComponent(ptQuery)}`),
                this.restRequestFn(`/tooling/query/?q=${encodeURIComponent(cdcMemberQuery)}`)
            ]);

            if (
                ptRes.status === 'fulfilled' &&
                ptRes.value &&
                ptRes.value.body &&
                Array.isArray(ptRes.value.body.records)
            ) {
                this._pushTopics = ptRes.value.body.records;
            }
            if (
                cdcRes.status === 'fulfilled' &&
                cdcRes.value &&
                cdcRes.value.body &&
                Array.isArray(cdcRes.value.body.records)
            ) {
                this._enabledCdcEntities = cdcRes.value.body.records;
            }

            this._auxLoaded = true;
            this.rebuildCatalog();
        } finally {
            this.isLoadingCatalog = false;
        }
    }

    handleRefreshCatalog() {
        this.maybeLoadAuxiliaryCatalog(true);
    }

    // =========================================================================
    // SUBSCRIPTION CONTROLS GETTERS & HANDLERS
    // =========================================================================

    get hasCometdBridgeFallback() {
        return Boolean(this._bridgeReady && typeof this.cometdSubscribeFn === 'function');
    }

    get empStatusBadgeClass() {
        if (!this.empEnabled && !this.hasCometdBridgeFallback) return 'type-badge badge-delete';
        if (this.activeSubscriptions.length > 0) return 'type-badge badge-live';
        if (!this.empEnabled && this.hasCometdBridgeFallback) return 'type-badge badge-warn';
        return 'type-badge';
    }

    get empStatusBadgeLabel() {
        if (this.streamingTransport === 'bridge_cometd') {
            if (this.activeSubscriptions.length > 0) {
                return `CometD Bridge Live (${this.activeSubscriptions.length} channel${this.activeSubscriptions.length === 1 ? '' : 's'})`;
            }
            return 'CometD Bridge Ready';
        }
        if (!this.empEnabled) {
            return this.hasCometdBridgeFallback ? 'CometD Bridge Fallback' : 'EMP API Unavailable';
        }
        if (this.activeSubscriptions.length > 0) {
            return `EMP Live (${this.activeSubscriptions.length} channel${this.activeSubscriptions.length === 1 ? '' : 's'})`;
        }
        return 'EMP API Ready';
    }

    get categoryTabs() {
        return CATEGORY_TABS.map((t) => ({
            ...t,
            chipClass: `oc-seg-item ${this.channelCategory === t.key ? 'active' : ''}`
        }));
    }

    get isGenericCategory() {
        return this.channelCategory === 'generic';
    }

    get isNotGenericCategory() {
        return !this.isGenericCategory;
    }

    get rawChannelsForCategory() {
        if (this.channelCategory === 'platform_event') return this.catalog.platformEvents || [];
        if (this.channelCategory === 'cdc') return this.catalog.cdcChannels || [];
        if (this.channelCategory === 'pushtopic') return this.catalog.pushTopicChannels || [];
        return [];
    }

    get filteredCatalogOptions() {
        const items = this.rawChannelsForCategory;
        const q = (this.catalogSearchTerm || '').trim().toLowerCase();
        const filtered = q
            ? items.filter(
                  (item) =>
                      item.channel.toLowerCase().includes(q) ||
                      (item.name && item.name.toLowerCase().includes(q)) ||
                      (item.label && item.label.toLowerCase().includes(q))
              )
            : items;
        return filtered.map((item) => ({
            ...item,
            optionLabel: `${item.channel} — ${item.label}${item.badge ? ` [${item.badge}]` : ''}`,
            selected: item.channel === this.selectedCatalogChannel
        }));
    }

    get hasCatalogOptions() {
        return this.filteredCatalogOptions.length > 0;
    }

    get channelPathPlaceholder() {
        if (this.channelCategory === 'cdc') return '/data/AccountChangeEvent or /data/ChangeEvents';
        if (this.channelCategory === 'pushtopic') return '/topic/MyPushTopic';
        if (this.channelCategory === 'generic') return '/data/MyCustomChannel__chn or /event/MyEvent__e';
        return '/event/MyEvent__e';
    }

    get replayModeOptions() {
        return [
            { value: '-1', label: '-1 (New Events Only)', selected: this.replayMode === '-1' },
            { value: '-2', label: '-2 (All Retained Events)', selected: this.replayMode === '-2' },
            { value: 'custom', label: 'Custom Replay ID', selected: this.replayMode === 'custom' }
        ];
    }

    get isCustomReplayMode() {
        return this.replayMode === 'custom';
    }

    get hasActiveSubscriptions() {
        return this.activeSubscriptions.length > 0;
    }

    get isSubscribeDisabled() {
        return (
            (!this.empEnabled && !this.hasCometdBridgeFallback) ||
            this.isSubscribing ||
            !String(this.channelInput || '').trim()
        );
    }

    handleSelectCategory(event) {
        const cat = event.currentTarget.dataset.category;
        if (!cat || cat === this.channelCategory) return;
        this.channelCategory = cat;
        this.catalogSearchTerm = '';
        const items = this.rawChannelsForCategory;
        if (items.length > 0) {
            this.selectedCatalogChannel = items[0].channel;
            this.channelInput = items[0].channel;
        } else if (cat === 'generic') {
            this.selectedCatalogChannel = '';
        }
    }

    handleCatalogSearchInput(event) {
        this.catalogSearchTerm = event.target.value || '';
    }

    handleCatalogSelectChange(event) {
        const val = event.target.value || '';
        this.selectedCatalogChannel = val;
        if (val) {
            this.channelInput = val;
            if (this.channelCategory === 'platform_event') {
                const evName = extractEventObjectName(val);
                const meta = (this.catalog.publishableEvents || []).find((e) => e.name === evName);
                if (meta && !this.publishEventName) {
                    this.publishEventName = evName;
                    this.maybeLoadPublishDescribe();
                }
            }
        }
    }

    handleChannelInputChange(event) {
        this.channelInput = event.target.value || '';
    }

    handleReplayModeChange(event) {
        this.replayMode = event.target.value || '-1';
    }

    handleCustomReplayIdChange(event) {
        this.customReplayId = event.target.value || '';
    }

    handleDismissEmpError() {
        this.empErrorMessage = '';
    }

    async handleSubscribe() {
        const channel = normalizeChannelPath(this.channelInput || this.selectedCatalogChannel, this.channelCategory);
        if (!channel) {
            this.showToast('Missing Channel', 'Enter or select a valid streaming channel path.', 'warning');
            return;
        }

        let replayId = -1;
        if (this.replayMode === '-2') {
            replayId = -2;
        } else if (this.replayMode === 'custom') {
            const parsed = Number(String(this.customReplayId || '').trim());
            if (!Number.isInteger(parsed) || parsed < -2) {
                this.showToast(
                    'Invalid Replay ID',
                    'Custom Replay ID must be an integer greater than or equal to -2.',
                    'warning'
                );
                return;
            }
            replayId = parsed;
        }

        await this.subscribeToChannel(channel, replayId);
    }

    async subscribeToChannel(channel, replayId = -1) {
        await this.ensureEmpApiInitialized();

        if (!this.empEnabled && !this.hasCometdBridgeFallback) {
            this.showToast('EMP API Unavailable', 'Streaming EMP API is disabled in this context.', 'error');
            return;
        }
        if (
            this.activeSubscriptions.some((s) => s.channel === channel) ||
            this._pendingSubscribeChannels.has(channel)
        ) {
            this.showToast('Already Subscribed', `Already listening on ${channel}.`, 'info');
            return;
        }

        this.isSubscribing = true;
        this.empErrorMessage = '';
        this._pendingSubscribeChannels.add(channel);

        try {
            let sub = null;
            let usedTransport =
                this.streamingTransport === 'bridge_cometd' || (!this.empEnabled && this.hasCometdBridgeFallback)
                    ? 'bridge_cometd'
                    : 'empApi';

            if (usedTransport === 'bridge_cometd') {
                sub = await this.cometdSubscribeFn(channel, replayId);
            } else {
                try {
                    sub = await subscribe(channel, replayId, (message) => {
                        this.handleIncomingEmpMessage(channel, message);
                    });
                } catch (empErr) {
                    if (isEmpContextFallbackError(empErr) && this.hasCometdBridgeFallback) {
                        usedTransport = 'bridge_cometd';
                        this.streamingTransport = 'bridge_cometd';
                        sub = await this.cometdSubscribeFn(channel, replayId);
                    } else {
                        throw empErr;
                    }
                }
            }

            if (this._isDisconnected || !this._pendingSubscribeChannels.has(channel)) {
                this._pendingSubscribeChannels.delete(channel);
                if (usedTransport === 'bridge_cometd') {
                    if (typeof this.cometdUnsubscribeFn === 'function') {
                        await this.cometdUnsubscribeFn(channel);
                    }
                } else if (sub) {
                    await unsubscribe(sub, () => {});
                }
                return;
            }

            this._pendingSubscribeChannels.delete(channel);
            this.activeSubscriptions = [
                ...this.activeSubscriptions,
                {
                    channel,
                    channelType: classifyChannel(channel),
                    replayId,
                    subscription: sub,
                    transport: usedTransport,
                    eventCount: 0,
                    subscribedAt: new Date().toLocaleTimeString(),
                    badgeLabel: usedTransport === 'bridge_cometd' ? `Bridge • Replay ${replayId}` : `Replay ${replayId}`
                }
            ];
            this.emitStreamStatus();
            this.showToast(
                usedTransport === 'bridge_cometd' ? 'Subscribed (CometD Bridge)' : 'Subscribed',
                usedTransport === 'bridge_cometd'
                    ? `Listening on ${channel} via Visualforce CometD bridge (Replay ${replayId}).`
                    : `Listening on ${channel} (Replay ${replayId})`,
                'success'
            );
        } catch (err) {
            this._pendingSubscribeChannels.delete(channel);
            let msg = formatEmpError(err);
            if (isEmpContextFallbackError(err) || /BAYEUX_BROWSER/i.test(msg)) {
                msg +=
                    ' (Tip: Native EMP API is unsupported in popped-out Utility Bar windows; dock the Utility Bar or click "Full Screen Tab" in the header.)';
            }
            this.empErrorMessage = msg;
            this.emitStreamError({ message: msg, channel, source: 'subscribe' });
            this.showToast('Subscription Failed', msg, 'error');
        } finally {
            this.isSubscribing = false;
        }
    }

    async handleUnsubscribeOne(event) {
        const channel = event.currentTarget.dataset.channel;
        if (!channel) return;
        this._pendingSubscribeChannels.delete(channel);

        const target = this.activeSubscriptions.find((s) => s.channel === channel);
        if (!target) return;

        this.activeSubscriptions = this.activeSubscriptions.filter((s) => s.channel !== channel);
        this.emitStreamStatus();

        try {
            if (target.transport === 'bridge_cometd') {
                if (typeof this.cometdUnsubscribeFn === 'function') {
                    await this.cometdUnsubscribeFn(channel);
                }
            } else if (target.subscription) {
                await unsubscribe(target.subscription, () => {});
            }
        } catch (err) {
            this.empErrorMessage = formatEmpError(err);
        }
    }

    async handleUnsubscribeAll() {
        await this.unsubscribeAll();
        this.showToast('Unsubscribed', 'Closed all active streaming subscriptions.', 'info');
    }

    // =========================================================================
    // LIVE EVENT STREAM, PAUSE BUFFERING & FILTERING
    // =========================================================================

    handleIncomingEmpMessage(subscribedChannel, rawMessage) {
        if (this._isDisconnected) return;
        const seq = ++this._seq;
        const normalized = normalizeEmpMessage(rawMessage, subscribedChannel, seq, new Date());

        this.activeSubscriptions = this.activeSubscriptions.map((sub) => {
            if (
                sub.channel === subscribedChannel ||
                sub.channel === normalized.channel ||
                (sub.channel === '/data/ChangeEvents' && normalized.channelType === 'cdc')
            ) {
                return { ...sub, eventCount: sub.eventCount + 1 };
            }
            return sub;
        });

        if (this.isPaused) {
            this.queuedEvents = [normalized, ...this.queuedEvents].slice(0, MAX_STREAM_BUFFER);
        } else {
            this.events = [normalized, ...this.events].slice(0, MAX_STREAM_BUFFER);
            if (!this.selectedEventId) {
                this.selectedEventId = normalized.id;
            }
        }
        this.emitStreamStatus();
        if (/^GAP/i.test(normalized.changeType || '')) {
            this.emitStreamError({
                message: `${normalized.changeType} received on ${normalized.channel}`,
                channel: normalized.channel,
                source: 'cdc_gap',
                eventId: normalized.id
            });
        }
    }

    emitStreamError({ message, channel = '', source = 'emp', eventId = '' }) {
        this.dispatchEvent(
            new CustomEvent('streamerror', {
                detail: {
                    message: message || 'Streaming error occurred.',
                    channel,
                    source,
                    eventId
                }
            })
        );
    }

    emitStreamStatus() {
        this.dispatchEvent(
            new CustomEvent('streamstatuschange', {
                detail: {
                    activeSubscriptionCount: this.activeSubscriptions.length,
                    totalEventCount: this.events.length,
                    queuedCount: this.queuedEvents.length,
                    isPaused: this.isPaused
                }
            })
        );
    }

    get pauseToggleLabel() {
        if (this.isPaused) {
            return this.queuedEvents.length > 0 ? `Resume (${this.queuedEvents.length} queued)` : 'Resume Stream';
        }
        return 'Pause Stream';
    }

    get pauseToggleVariant() {
        return this.isPaused ? 'brand' : 'neutral';
    }

    get pauseToggleIcon() {
        return this.isPaused ? 'utility:play' : 'utility:pause';
    }

    get hasQueuedEvents() {
        return this.isPaused && this.queuedEvents.length > 0;
    }

    get filterValidation() {
        return validateFilterExpression(this.filterQuery, this.filterUseRegex);
    }

    get hasFilterError() {
        return !this.filterValidation.valid;
    }

    get filterErrorMessage() {
        return this.filterValidation.error || '';
    }

    get filterRegexBtnClass() {
        return `filter-chip ${this.filterUseRegex ? 'active' : ''}`;
    }

    get channelFilterChips() {
        const channelCounts = new Map();
        this.activeSubscriptions.forEach((s) => {
            channelCounts.set(s.channel, 0);
        });
        this.events.forEach((e) => {
            channelCounts.set(e.channel, (channelCounts.get(e.channel) || 0) + 1);
        });
        const chips = [
            {
                key: 'all',
                label: `All Channels (${this.events.length})`,
                chipClass: `filter-chip ${this.filterChannel === 'all' ? 'active' : ''}`
            }
        ];
        Array.from(channelCounts.entries()).forEach(([ch, count]) => {
            chips.push({
                key: ch,
                label: `${ch} (${count})`,
                chipClass: `filter-chip ${this.filterChannel === ch ? 'active' : ''}`
            });
        });
        return chips;
    }

    get changeTypeFilterChips() {
        return CHANGE_TYPE_FILTERS.map((ct) => ({
            ...ct,
            chipClass: `filter-chip ${this.filterChangeType === ct.key ? 'active' : ''}`
        }));
    }

    get filteredEvents() {
        const cache = this._filteredEventsCache;
        if (
            cache &&
            cache.events === this.events &&
            cache.filterQuery === this.filterQuery &&
            cache.filterUseRegex === this.filterUseRegex &&
            cache.filterChannel === this.filterChannel &&
            cache.filterChangeType === this.filterChangeType &&
            cache.selectedEventId === this.selectedEventId &&
            cache.diffLeftEventId === this.diffLeftEventId &&
            cache.diffRightEventId === this.diffRightEventId &&
            cache.displayLocalTime === this.displayLocalTime
        ) {
            return cache.result;
        }
        const predicate = compilePayloadFilter({
            queryText: this.filterQuery,
            useRegex: this.filterUseRegex,
            channelFilter: this.filterChannel,
            changeTypeFilter: this.filterChangeType
        });
        const result = this.events.filter(predicate).map((evt) => ({
            ...evt,
            formattedTime: evt.receivedAt
                ? formatDateTimeForDisplay(evt.receivedAt, this.displayLocalTime, {
                      timeOnly: true,
                      fallbackFormat: 'utc'
                  })
                : evt.formattedTime,
            rowClass: `stream-row ${evt.id === this.selectedEventId ? 'selected' : ''}`,
            replayLabel: evt.replayId !== null ? `#${evt.replayId}` : '—',
            diffABtnClass: `icon-btn ${evt.id === this.diffLeftEventId ? 'btn-active-a' : ''}`,
            diffBBtnClass: `icon-btn ${evt.id === this.diffRightEventId ? 'btn-active-b' : ''}`,
            canReplay: evt.channelType === 'platform_event',
            hasRecordIds: evt.recordIds.length > 0,
            recordChips: evt.recordIds.slice(0, 3)
        }));
        this._filteredEventsCache = {
            events: this.events,
            filterQuery: this.filterQuery,
            filterUseRegex: this.filterUseRegex,
            filterChannel: this.filterChannel,
            filterChangeType: this.filterChangeType,
            selectedEventId: this.selectedEventId,
            diffLeftEventId: this.diffLeftEventId,
            diffRightEventId: this.diffRightEventId,
            displayLocalTime: this.displayLocalTime,
            result
        };
        return result;
    }

    get hasEvents() {
        return this.events.length > 0;
    }

    get hasFilteredEvents() {
        return this.filteredEvents.length > 0;
    }

    get streamCountLabel() {
        return `${this.filteredEvents.length} of ${this.events.length} events (max ${MAX_STREAM_BUFFER})`;
    }

    handleTogglePause() {
        if (this.isPaused) {
            this.isPaused = false;
            if (this.queuedEvents.length > 0) {
                this.events = [...this.queuedEvents, ...this.events].slice(0, MAX_STREAM_BUFFER);
                this.queuedEvents = [];
                if (!this.selectedEventId && this.events.length > 0) {
                    this.selectedEventId = this.events[0].id;
                }
            }
        } else {
            this.isPaused = true;
        }
        this.emitStreamStatus();
    }

    handleClearEvents() {
        this.events = [];
        this.queuedEvents = [];
        this.selectedEventId = '';
        this.diffLeftEventId = '';
        this.diffRightEventId = '';
        this.emitStreamStatus();
    }

    handleExportStreamJson() {
        const list = this.filteredEvents;
        if (list.length === 0) {
            this.showToast('Nothing to Export', 'No matching events in the stream buffer.', 'warning');
            return;
        }
        const payload = list.map((e) => e.rawMessage);
        const result = downloadTextFile('sf_events_stream.json', JSON.stringify(payload, null, 2));
        if (result.ok) {
            this.showToast('Export Started', `Exported ${list.length} event(s) to JSON.`, 'success');
        } else {
            this.showToast('Export Failed', result.error || 'Could not export stream JSON.', 'error');
        }
    }

    handleFilterQueryChange(event) {
        this.filterQuery = event.target.value || '';
    }

    handleToggleFilterRegex() {
        this.filterUseRegex = !this.filterUseRegex;
    }

    handleSelectChannelFilter(event) {
        const key = event.currentTarget.dataset.channel;
        if (key) {
            this.filterChannel = key;
        }
    }

    handleSelectChangeTypeFilter(event) {
        const key = event.currentTarget.dataset.changetype;
        if (key) {
            this.filterChangeType = key;
        }
    }

    handleSelectStreamEvent(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        this.selectedEventId = id;
        if (this.rightPanelTab !== 'inspector') {
            this.rightPanelTab = 'inspector';
        }
    }

    handleInspectRecordId(event) {
        event.stopPropagation();
        const recordId = event.currentTarget.dataset.recordId;
        if (!recordId) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId } }));
    }

    // =========================================================================
    // RIGHT WORKBENCH TABS: INSPECTOR, JSON DIFF & PUBLISHER
    // =========================================================================

    get isRightInspector() {
        return this.rightPanelTab === 'inspector';
    }
    get isRightDiff() {
        return this.rightPanelTab === 'diff';
    }
    get isRightPublisher() {
        return this.rightPanelTab === 'publisher';
    }

    get rightInspectorTabClass() {
        return `workbench-tab ${this.isRightInspector ? 'active' : ''}`;
    }
    get rightDiffTabClass() {
        return `workbench-tab ${this.isRightDiff ? 'active' : ''}`;
    }
    get rightPublisherTabClass() {
        return `workbench-tab ${this.isRightPublisher ? 'active' : ''}`;
    }

    handleSwitchRightTab(event) {
        const tab = event.currentTarget.dataset.tab;
        if (!tab) return;
        this.rightPanelTab = tab;
        if (tab === 'publisher') {
            this.maybeLoadPublishDescribe();
        }
    }

    handleOpenPublisherPanel() {
        this.rightPanelTab = 'publisher';
        this.maybeLoadPublishDescribe();
    }

    // ---- Event Inspector ----

    get selectedEvent() {
        if (!this.selectedEventId) return null;
        return this.events.find((e) => e.id === this.selectedEventId) || null;
    }

    get hasSelectedEvent() {
        return Boolean(this.selectedEvent);
    }

    get isInspectorPayloadScope() {
        return this.inspectorScope === 'payload';
    }
    get inspectorPayloadChipClass() {
        return `filter-chip ${this.inspectorScope === 'payload' ? 'active' : ''}`;
    }
    get inspectorEnvelopeChipClass() {
        return `filter-chip ${this.inspectorScope === 'envelope' ? 'active' : ''}`;
    }

    get selectedEventFormattedJson() {
        const evt = this.selectedEvent;
        if (!evt) return '';
        const target = this.inspectorScope === 'envelope' ? evt.rawMessage : evt.payload;
        try {
            return JSON.stringify(target, null, 2);
        } catch {
            return String(target || '');
        }
    }

    get selectedEventHasCdcMeta() {
        const evt = this.selectedEvent;
        if (!evt) return false;
        return Boolean(
            evt.entityName || evt.recordIds.length > 0 || evt.changedFields.length > 0 || evt.nulledFields.length > 0
        );
    }

    get selectedEventCanReplay() {
        return Boolean(this.selectedEvent && this.selectedEvent.channelType === 'platform_event');
    }

    get selectedEventMetadataObjectName() {
        const evt = this.selectedEvent;
        if (!evt) return '';
        if (evt.entityName) return evt.entityName;
        if (evt.channelType === 'platform_event') return extractEventObjectName(evt.channel);
        return '';
    }

    handleSelectInspectorScope(event) {
        const scope = event.currentTarget.dataset.scope;
        if (scope === 'payload' || scope === 'envelope') {
            this.inspectorScope = scope;
        }
    }

    handleCopySelectedEventJson() {
        if (!this.selectedEventFormattedJson) return;
        copyTextToClipboard(this.selectedEventFormattedJson).then(() => {
            this.showToast('Copied', 'Event JSON copied to clipboard.', 'success');
        });
    }

    handleInspectSelectedMetadata() {
        const objName = this.selectedEventMetadataObjectName;
        if (!objName) return;
        this.dispatchEvent(new CustomEvent('openmetadata', { detail: { objectName: objName } }));
    }

    // ---- JSON Diff Workbench ----

    get diffEventOptionsA() {
        return this.events.map((e) => ({
            id: e.id,
            label: `#${e.seq} • ${e.formattedTime} • ${e.channel} (${e.changeType})`,
            selected: e.id === this.diffLeftEventId
        }));
    }

    get diffEventOptionsB() {
        return this.events.map((e) => ({
            id: e.id,
            label: `#${e.seq} • ${e.formattedTime} • ${e.channel} (${e.changeType})`,
            selected: e.id === this.diffRightEventId
        }));
    }

    get diffLeftEvent() {
        return this.events.find((e) => e.id === this.diffLeftEventId) || null;
    }

    get diffRightEvent() {
        return this.events.find((e) => e.id === this.diffRightEventId) || null;
    }

    get hasBothDiffEvents() {
        return Boolean(this.diffLeftEvent && this.diffRightEvent);
    }

    get diffScopePayloadClass() {
        return `filter-chip ${this.diffScope === 'payload' ? 'active' : ''}`;
    }
    get diffScopeEnvelopeClass() {
        return `filter-chip ${this.diffScope === 'envelope' ? 'active' : ''}`;
    }
    get diffChangedOnlyClass() {
        return `filter-chip ${this.diffChangedOnly ? 'active' : ''}`;
    }
    get diffViewTableClass() {
        return `filter-chip ${this.diffViewMode === 'table' ? 'active' : ''}`;
    }
    get diffViewUnifiedClass() {
        return `filter-chip ${this.diffViewMode === 'unified' ? 'active' : ''}`;
    }
    get isDiffTableMode() {
        return this.diffViewMode === 'table';
    }

    get computedDiffResult() {
        if (!this.hasBothDiffEvents) {
            return {
                entries: [],
                summary: { added: 0, removed: 0, changed: 0, unchanged: 0, total: 0, hasChanges: false },
                unifiedLines: []
            };
        }
        return computeEventDiff(this.diffLeftEvent, this.diffRightEvent, { scope: this.diffScope });
    }

    get visibleDiffEntries() {
        const entries = this.computedDiffResult.entries || [];
        return this.diffChangedOnly ? entries.filter((e) => e.isChange) : entries;
    }

    get visibleUnifiedLines() {
        const lines = this.computedDiffResult.unifiedLines || [];
        return this.diffChangedOnly ? lines.filter((l) => l.isChange) : lines;
    }

    get diffHasNoChanges() {
        return this.hasBothDiffEvents && !this.computedDiffResult.summary.hasChanges;
    }

    handleSetDiffA(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        this.diffLeftEventId = id;
    }

    handleSetDiffB(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.id;
        if (!id) return;
        this.diffRightEventId = id;
        if (this.diffLeftEventId) {
            this.rightPanelTab = 'diff';
        }
    }

    handleDiffWithPrevious(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.id || this.selectedEventId;
        if (!id) return;
        const idx = this.events.findIndex((e) => e.id === id);
        if (idx === -1) return;
        const current = this.events[idx];
        const olderSameChannel = this.events.slice(idx + 1).find((e) => e.channel === current.channel);
        const previous = olderSameChannel || this.events[idx + 1];
        if (!previous) {
            this.showToast('No Previous Event', 'Need at least two captured events to compare.', 'info');
            return;
        }
        this.diffLeftEventId = previous.id;
        this.diffRightEventId = current.id;
        this.rightPanelTab = 'diff';
    }

    handleDiffSelectAChange(event) {
        this.diffLeftEventId = event.target.value || '';
    }

    handleDiffSelectBChange(event) {
        this.diffRightEventId = event.target.value || '';
    }

    handleSwapDiffEvents() {
        const prevLeft = this.diffLeftEventId;
        this.diffLeftEventId = this.diffRightEventId;
        this.diffRightEventId = prevLeft;
    }

    handleDiffScopeChange(event) {
        const scope = event.currentTarget.dataset.scope;
        if (scope === 'payload' || scope === 'envelope') {
            this.diffScope = scope;
        }
    }

    handleToggleDiffChangedOnly() {
        this.diffChangedOnly = !this.diffChangedOnly;
    }

    handleDiffViewModeChange(event) {
        const mode = event.currentTarget.dataset.mode;
        if (mode === 'table' || mode === 'unified') {
            this.diffViewMode = mode;
        }
    }

    handleCopyDiffOutput() {
        if (!this.hasBothDiffEvents) return;
        let text = '';
        if (this.diffViewMode === 'unified') {
            text = this.visibleUnifiedLines.map((l) => `${l.prefix} ${l.text}`).join('\n');
        } else {
            text = JSON.stringify(
                this.visibleDiffEntries.map((e) => ({
                    path: e.path,
                    status: e.status,
                    before: e.beforeText,
                    after: e.afterText
                })),
                null,
                2
            );
        }
        copyTextToClipboard(text).then(() => {
            this.showToast('Copied', 'JSON diff copied to clipboard.', 'success');
        });
    }

    // =========================================================================
    // PUBLISH EVENT COMPOSER (POST /sobjects/MyEvent__e)
    // =========================================================================

    get publishableEventOptions() {
        return (this.catalog.publishableEvents || []).map((ev) => ({
            ...ev,
            optionLabel: `${ev.label} (${ev.name})`,
            selected: ev.name === this.publishEventName
        }));
    }

    get hasPublishableCatalogEvents() {
        return this.publishableEventOptions.length > 0;
    }

    get isPublisherFormMode() {
        return this.publisherMode === 'form';
    }
    get isPublisherJsonMode() {
        return this.publisherMode === 'json';
    }
    get publisherFormTabClass() {
        return `filter-chip ${this.isPublisherFormMode ? 'active' : ''}`;
    }
    get publisherJsonTabClass() {
        return `filter-chip ${this.isPublisherJsonMode ? 'active' : ''}`;
    }

    get hasPublisherFields() {
        return this.publisherFields.length > 0;
    }

    get decoratedPublisherFields() {
        return this.publisherFields.map((f) => {
            const raw = this.publishFormValues[f.name];
            const strVal = raw === null || raw === undefined ? '' : String(raw);
            return {
                ...f,
                currentValue: strVal,
                boolChecked: Boolean(raw),
                maxLengthAttr: f.length > 0 ? f.length : null,
                picklistSelectOptions: (f.picklistOptions || []).map((opt) => ({
                    ...opt,
                    selected: opt.value === strVal
                }))
            };
        });
    }

    get publisherPreviewJson() {
        const { payload } = buildPublishPayload(
            this.publisherFields,
            this.publishFormValues,
            this.publishTouchedFields
        );
        return JSON.stringify(payload, null, 2);
    }

    get publishTargetChannel() {
        const clean = String(this.publishEventName || '').trim();
        return clean ? `/event/${clean}` : '';
    }

    get canQuickSubscribePublishTarget() {
        const target = this.publishTargetChannel;
        return Boolean(target && !this.activeSubscriptions.some((s) => s.channel === target));
    }

    get quickSubscribeLabel() {
        return `Subscribe to ${this.publishTargetChannel}`;
    }

    get isPublishDisabled() {
        return (
            this.readOnlyMode ||
            this.isPublishing ||
            !this._bridgeReady ||
            !String(this.publishEventName || '').trim() ||
            Boolean(this.isPublisherJsonMode && this.publishRawJsonError)
        );
    }

    get hasPublishValidationErrors() {
        return this.publishValidationErrors.length > 0;
    }

    get publishResultClass() {
        if (!this.publishResult) return '';
        return this.publishResult.ok ? 'success-banner' : 'error-banner';
    }

    get hasPublishHistory() {
        return this.publishHistory.length > 0;
    }

    maybeLoadPublishDescribe() {
        if (
            this._bridgeReady &&
            (this._isActiveTab || this.rightPanelTab === 'publisher') &&
            this.publishEventName &&
            !this.publishDescribe &&
            !this.isLoadingPublishDescribe
        ) {
            this.loadPublishEventDescribe(this.publishEventName);
        }
    }

    async loadPublishEventDescribe(eventName) {
        const clean = String(eventName || '').trim();
        if (!clean || typeof this.getObjectDescribeFn !== 'function' || !this._bridgeReady) {
            return;
        }
        const seq = ++this._describeSeq;
        this.isLoadingPublishDescribe = true;
        this.publishDescribeError = '';
        this.publishValidationErrors = [];
        try {
            const desc = await this.getObjectDescribeFn(clean, {
                useToolingApi: false,
                allowUiFallback: false
            });
            if (seq !== this._describeSeq) return;
            this.publishDescribe = desc || null;
            this.publisherFields = buildPublisherFieldsFromDescribe(desc);
            this.publishFormValues = createInitialFormValues(this.publisherFields);
            this.publishTouchedFields = {};
            this.syncRawJsonFromForm();
        } catch (err) {
            if (seq === this._describeSeq) {
                this.publishDescribe = null;
                this.publisherFields = [];
                this.publishDescribeError = err.message || String(err);
            }
        } finally {
            if (seq === this._describeSeq) {
                this.isLoadingPublishDescribe = false;
            }
        }
    }

    syncRawJsonFromForm() {
        const { payload } = buildPublishPayload(
            this.publisherFields,
            this.publishFormValues,
            this.publishTouchedFields
        );
        this.publishRawJson = JSON.stringify(payload, null, 2);
        this.publishRawJsonError = '';
    }

    handlePublishSelectChange(event) {
        const val = (event.target.value || '').trim();
        if (!val) return;
        this.publishEventName = val;
        this.publishDescribe = null;
        this.publishResult = null;
        this.loadPublishEventDescribe(val);
    }

    handlePublishEventNameInput(event) {
        this.publishEventName = (event.target.value || '').trim();
    }

    handleReloadPublishDescribe() {
        const clean = String(this.publishEventName || '').trim();
        if (!clean) {
            this.showToast('Event Required', 'Enter a Platform Event API name (e.g. MyEvent__e).', 'warning');
            return;
        }
        this.loadPublishEventDescribe(clean);
    }

    handleQuickSubscribePublishEvent() {
        const target = this.publishTargetChannel;
        if (!target) return;
        this.channelCategory = 'platform_event';
        this.selectedCatalogChannel = target;
        this.channelInput = target;
        this.subscribeToChannel(target, -1);
    }

    handleSwitchPublisherMode(event) {
        const nextMode = event.currentTarget.dataset.mode;
        if (!nextMode || nextMode === this.publisherMode) return;
        if (nextMode === 'json') {
            this.syncRawJsonFromForm();
            this.publisherMode = 'json';
        } else {
            if (this.publishRawJsonError) {
                this.showToast('Invalid JSON', 'Fix JSON syntax errors before switching to Form view.', 'warning');
                return;
            }
            try {
                const parsed = JSON.parse(this.publishRawJson || '{}');
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    throw new Error('JSON payload must be a JSON object.');
                }
                const { formValues, touchedFields } = hydrateFormValuesFromPayload(this.publisherFields, parsed);
                this.publishFormValues = formValues;
                this.publishTouchedFields = touchedFields;
                this.publisherMode = 'form';
            } catch (err) {
                this.publishRawJsonError = err.message || 'Invalid JSON';
                this.showToast('Invalid JSON', this.publishRawJsonError, 'warning');
            }
        }
    }

    handleFillSampleValues() {
        if (this.publisherFields.length === 0) return;
        const { formValues, touchedFields } = generateSampleValuesForFields(this.publisherFields, new Date());
        this.publishFormValues = formValues;
        this.publishTouchedFields = touchedFields;
        this.publishValidationErrors = [];
        this.syncRawJsonFromForm();
    }

    handleResetPublishForm() {
        this.publishFormValues = createInitialFormValues(this.publisherFields);
        this.publishTouchedFields = {};
        this.publishValidationErrors = [];
        this.publishResult = null;
        this.syncRawJsonFromForm();
    }

    handlePublisherFieldInput(event) {
        const fieldName = event.currentTarget.dataset.field;
        if (!fieldName) return;
        this.publishFormValues = {
            ...this.publishFormValues,
            [fieldName]: event.target.value
        };
        this.publishTouchedFields = {
            ...this.publishTouchedFields,
            [fieldName]: true
        };
        this.publishValidationErrors = [];
    }

    handlePublisherFieldCheckbox(event) {
        const fieldName = event.currentTarget.dataset.field;
        if (!fieldName) return;
        this.publishFormValues = {
            ...this.publishFormValues,
            [fieldName]: event.target.checked
        };
        this.publishTouchedFields = {
            ...this.publishTouchedFields,
            [fieldName]: true
        };
        this.publishValidationErrors = [];
    }

    handleFillNowField(event) {
        const fieldName = event.currentTarget.dataset.field;
        const fieldType = event.currentTarget.dataset.type;
        if (!fieldName) return;
        const now = new Date();
        const val = fieldType === 'date' ? formatDateOnly(now) : formatDateTimeLocal(now);
        this.publishFormValues = {
            ...this.publishFormValues,
            [fieldName]: val
        };
        this.publishTouchedFields = {
            ...this.publishTouchedFields,
            [fieldName]: true
        };
        this.publishValidationErrors = [];
    }

    handleRawJsonInput(event) {
        const raw = event.target.value || '';
        this.publishRawJson = raw;
        try {
            const parsed = JSON.parse(raw || '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                this.publishRawJsonError = 'Payload must be a JSON object.';
            } else {
                this.publishRawJsonError = '';
            }
        } catch (err) {
            this.publishRawJsonError = err.message || 'Invalid JSON syntax.';
        }
    }

    async handleReplayInPublisher(event) {
        event.stopPropagation();
        const id = event.currentTarget.dataset.id || this.selectedEventId;
        const target = this.events.find((e) => e.id === id);
        if (!target) return;

        const eventName = extractEventObjectName(target.channel);
        if (!eventName) {
            this.showToast('Replay Unsupported', 'Only Platform Events (/event/...) can be replayed.', 'warning');
            return;
        }

        this.rightPanelTab = 'publisher';
        if (this.publishEventName !== eventName || !this.publishDescribe) {
            this.publishEventName = eventName;
            await this.loadPublishEventDescribe(eventName);
        }

        const rawPayload = target.payload && typeof target.payload === 'object' ? target.payload : {};
        const cleanPayload = {};
        Object.keys(rawPayload).forEach((k) => {
            if (!SYSTEM_PAYLOAD_FIELDS.has(k)) {
                cleanPayload[k] = rawPayload[k];
            }
        });

        if (this.publisherFields.length > 0) {
            const { formValues, touchedFields } = hydrateFormValuesFromPayload(this.publisherFields, cleanPayload);
            this.publishFormValues = formValues;
            this.publishTouchedFields = touchedFields;
            this.publisherMode = 'form';
            this.syncRawJsonFromForm();
        } else {
            this.publishRawJson = JSON.stringify(cleanPayload, null, 2);
            this.publishRawJsonError = '';
            this.publisherMode = 'json';
        }
        this.publishValidationErrors = [];
        this.publishResult = null;
    }

    async handlePublishEvent() {
        if (this.readOnlyMode) {
            this.showToast(
                'Safe Mode Active',
                'Unlock Read-Only Safe Mode in the header before publishing events.',
                'warning'
            );
            return;
        }

        const eventName = String(this.publishEventName || '').trim();
        if (!eventName) {
            this.showToast('Event Required', 'Select or enter a Platform Event API name.', 'warning');
            return;
        }
        if (typeof this.restRequestFn !== 'function') return;

        let payloadToPublish = {};
        this.publishValidationErrors = [];
        this.publishResult = null;

        if (this.isPublisherJsonMode) {
            try {
                const parsed = JSON.parse(this.publishRawJson || '{}');
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    this.publishValidationErrors = ['JSON payload must be a plain JSON object.'];
                    return;
                }
                payloadToPublish = parsed;
            } catch (err) {
                this.publishValidationErrors = [err.message || 'Invalid JSON payload.'];
                return;
            }
        } else {
            const { payload, errors } = buildPublishPayload(
                this.publisherFields,
                this.publishFormValues,
                this.publishTouchedFields
            );
            if (errors.length > 0) {
                this.publishValidationErrors = errors;
                return;
            }
            payloadToPublish = payload;
        }

        if (this.isProduction && typeof this.confirmWriteFn === 'function') {
            const allowed = await this.confirmWriteFn({
                operationType: 'event_publish',
                objectName: eventName,
                recordCount: 1
            });
            if (!allowed) return;
        }

        this.isPublishing = true;
        try {
            const res = await this.restRequestFn(
                `/sobjects/${encodeURIComponent(eventName)}`,
                'POST',
                payloadToPublish
            );
            const body = (res && res.body) || {};
            const durationMs = res && res.durationMs ? res.durationMs : 0;

            if (body.success === false) {
                const errs = Array.isArray(body.errors)
                    ? body.errors.map((e) => e.message || JSON.stringify(e)).join(' | ')
                    : 'Platform Event publish failed.';
                throw new Error(errs);
            }

            const eventId = body.id || 'Published';
            const timestamp = new Date().toLocaleTimeString();
            this.publishResult = {
                ok: true,
                id: eventId,
                durationMs,
                eventName,
                timestamp,
                message: `Published ${eventName} successfully (ID: ${eventId}, ${durationMs} ms)`
            };

            const histKey = `pub_${++this._pubHistorySeq}_${Date.now()}`;
            this.publishHistory = [
                {
                    key: histKey,
                    eventName,
                    id: eventId,
                    durationMs,
                    timestamp,
                    payload: payloadToPublish,
                    preview: JSON.stringify(payloadToPublish).slice(0, 90)
                },
                ...this.publishHistory
            ].slice(0, 15);

            this.showToast('Event Published', `${eventName} published (ID: ${eventId}).`, 'success');
        } catch (err) {
            const msg = err.message || String(err);
            this.publishResult = {
                ok: false,
                eventName,
                message: `Publish failed: ${msg}`
            };
            this.showToast('Publish Failed', msg, 'error');
        } finally {
            this.isPublishing = false;
        }
    }

    async handleLoadPublishHistoryItem(event) {
        const key = event.currentTarget.dataset.key;
        const item = this.publishHistory.find((h) => h.key === key);
        if (!item) return;

        if (this.publishEventName !== item.eventName || !this.publishDescribe) {
            this.publishEventName = item.eventName;
            await this.loadPublishEventDescribe(item.eventName);
        }

        if (this.publisherFields.length > 0) {
            const { formValues, touchedFields } = hydrateFormValuesFromPayload(this.publisherFields, item.payload);
            this.publishFormValues = formValues;
            this.publishTouchedFields = touchedFields;
            this.publisherMode = 'form';
            this.syncRawJsonFromForm();
        } else {
            this.publishRawJson = JSON.stringify(item.payload, null, 2);
            this.publishRawJsonError = '';
            this.publisherMode = 'json';
        }
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
