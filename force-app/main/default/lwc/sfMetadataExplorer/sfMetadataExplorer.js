import { LightningElement, api } from 'lwc';
import { ShowToastEvent } from 'lightning/platformShowToastEvent';
import { buildCsvString, downloadTextFile, formatFieldTypeBadge } from 'c/orgCockpitService';

const OBJECT_SEARCH_DEBOUNCE_MS = 150;
const FIELD_FILTER_DEBOUNCE_MS = 150;
const INITIAL_VISIBLE_OBJECTS = 100;
const VISIBLE_OBJECTS_STEP = 100;
const INITIAL_VISIBLE_FIELDS = 100;
const VISIBLE_FIELDS_STEP = 100;

export default class SfMetadataExplorer extends LightningElement {
    _bridgeReady = false;
    _isActiveTab = false;
    _getObjectDescribeFn;
    _getObjectsCatalogFn = null;
    _objectsCatalogVersion = 0;
    _lastCatalogSource = null;
    _allObjectsList = [];
    _indexedObjects = [];

    @api
    get bridgeReady() {
        return this._bridgeReady;
    }
    set bridgeReady(val) {
        this._bridgeReady = Boolean(val);
        this.maybeDescribeInitialObject();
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
            this.maybeDescribeInitialObject();
        }
    }

    @api
    get getObjectDescribeFn() {
        return this._getObjectDescribeFn;
    }
    set getObjectDescribeFn(fn) {
        this._getObjectDescribeFn = fn;
        this.maybeDescribeInitialObject();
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
        if (nextList === this._lastCatalogSource && this._indexedObjects.length === nextList.length) {
            return;
        }
        this._lastCatalogSource = nextList;
        this._indexedObjects = nextList;
        this.hasAnyObjects = nextList.length > 0;
        this.recomputeFilteredObjects();
    }

    @api
    get allObjectsList() {
        return this._allObjectsList;
    }
    set allObjectsList(val) {
        const source = Array.isArray(val) ? val : [];
        this._allObjectsList = source;
        if (typeof this._getObjectsCatalogFn === 'function') {
            return;
        }
        const indexed = [];
        for (let i = 0; i < source.length; i++) {
            const o = source[i];
            if (!o || !o.name) continue;
            const name = String(o.name);
            const label = o.label ? String(o.label) : name;
            const keyPrefix = o.keyPrefix ? String(o.keyPrefix) : '';
            indexed.push({
                name,
                label,
                keyPrefix,
                custom: o.custom === true,
                _nameLower: o._nameLower || name.toLowerCase(),
                _labelLower: o._labelLower !== undefined ? o._labelLower : label.toLowerCase(),
                _prefixLower: o._prefixLower !== undefined ? o._prefixLower : keyPrefix.toLowerCase()
            });
        }
        this._indexedObjects = indexed;
        this.hasAnyObjects = indexed.length > 0;
        this.recomputeFilteredObjects();
    }

    maybeDescribeInitialObject() {
        if (
            this._bridgeReady &&
            this._isActiveTab &&
            typeof this._getObjectDescribeFn === 'function' &&
            !this.objectMetadata &&
            this.selectedMetaObjectName &&
            !this.isDescribingObject
        ) {
            this.describeSelectedMetadataObject(this.selectedMetaObjectName);
        }
    }

    objectSearchTerm = '';
    objCustomOnly = false;
    selectedMetaObjectName = 'Account';
    isDescribingObject = false;
    objectMetadata = null;
    metaSubTab = 'fields';
    metaFieldFilter = '';

    filteredObjectsList = [];
    totalMatchedObjectsCount = 0;
    hasAnyObjects = false;
    filteredMetaFields = [];
    totalMatchedFieldsCount = 0;

    _describeSeq = 0;
    _visibleObjectsLimit = INITIAL_VISIBLE_OBJECTS;
    _visibleFieldsLimit = INITIAL_VISIBLE_FIELDS;
    _pendingObjectSearchTerm = '';
    _pendingMetaFieldFilter = '';
    _objectSearchTimer = null;
    _fieldFilterTimer = null;
    _syncObjectSearchInput = false;
    _syncMetaFieldFilterInput = false;

    @api evaluateFormulaFn;
    playgroundInitialFormula = '';

    disconnectedCallback() {
        if (this._objectSearchTimer) {
            clearTimeout(this._objectSearchTimer);
            this._objectSearchTimer = null;
        }
        if (this._fieldFilterTimer) {
            clearTimeout(this._fieldFilterTimer);
            this._fieldFilterTimer = null;
        }
    }

    renderedCallback() {
        if (this._syncObjectSearchInput) {
            const objInput = this.template.querySelector('.object-search-input');
            if (objInput) {
                objInput.value = this._pendingObjectSearchTerm || '';
                this._syncObjectSearchInput = false;
            }
        }
        if (this._syncMetaFieldFilterInput) {
            const fieldInput = this.template.querySelector('.meta-field-filter-input');
            if (fieldInput) {
                fieldInput.value = this._pendingMetaFieldFilter || '';
                this._syncMetaFieldFilterInput = false;
            }
        }
    }

    @api
    selectObject(objectName) {
        if (!objectName) return Promise.resolve();
        this.selectedMetaObjectName = objectName;
        this.recomputeFilteredObjects();
        return this.describeSelectedMetadataObject(objectName);
    }

    @api
    getWorkspaceSnapshot() {
        return {
            selectedMetaObjectName: this.selectedMetaObjectName || 'Account',
            objectSearchTerm: this._pendingObjectSearchTerm || '',
            objCustomOnly: Boolean(this.objCustomOnly),
            metaSubTab: this.metaSubTab || 'fields',
            metaFieldFilter: this._pendingMetaFieldFilter || ''
        };
    }

    @api
    restoreWorkspaceSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') return;
        if (this._objectSearchTimer) {
            clearTimeout(this._objectSearchTimer);
            this._objectSearchTimer = null;
        }
        if (this._fieldFilterTimer) {
            clearTimeout(this._fieldFilterTimer);
            this._fieldFilterTimer = null;
        }
        if (typeof snapshot.objectSearchTerm === 'string') {
            this._pendingObjectSearchTerm = snapshot.objectSearchTerm;
            this.objectSearchTerm = snapshot.objectSearchTerm;
            this._syncObjectSearchInput = true;
            const objInput = this.template.querySelector('.object-search-input');
            if (objInput) {
                objInput.value = snapshot.objectSearchTerm;
                this._syncObjectSearchInput = false;
            }
        }
        if (typeof snapshot.objCustomOnly === 'boolean') {
            this.objCustomOnly = snapshot.objCustomOnly;
        }
        if (typeof snapshot.metaSubTab === 'string' && snapshot.metaSubTab) {
            this.metaSubTab = snapshot.metaSubTab;
        }
        if (typeof snapshot.metaFieldFilter === 'string') {
            this._pendingMetaFieldFilter = snapshot.metaFieldFilter;
            this.metaFieldFilter = snapshot.metaFieldFilter;
            this._syncMetaFieldFilterInput = true;
            const fieldInput = this.template.querySelector('.meta-field-filter-input');
            if (fieldInput) {
                fieldInput.value = snapshot.metaFieldFilter;
                this._syncMetaFieldFilterInput = false;
            }
        }
        this._visibleObjectsLimit = INITIAL_VISIBLE_OBJECTS;
        this._visibleFieldsLimit = INITIAL_VISIBLE_FIELDS;
        if (typeof snapshot.selectedMetaObjectName === 'string' && snapshot.selectedMetaObjectName) {
            const changed = snapshot.selectedMetaObjectName !== this.selectedMetaObjectName;
            this.selectedMetaObjectName = snapshot.selectedMetaObjectName;
            if (changed) {
                this.objectMetadata = null;
            }
            this.recomputeFilteredObjects();
            this.recomputeFilteredMetaFields();
            if (this._bridgeReady) {
                this.describeSelectedMetadataObject(this.selectedMetaObjectName);
            }
        } else {
            this.recomputeFilteredObjects();
            this.recomputeFilteredMetaFields();
        }
    }

    handleObjectSearchChange(event) {
        const val = event?.target?.value ?? '';
        this._pendingObjectSearchTerm = val;
        if (this._objectSearchTimer) {
            clearTimeout(this._objectSearchTimer);
            this._objectSearchTimer = null;
        }
        if (val === '') {
            this.applyObjectSearchTerm('');
            return;
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._objectSearchTimer = setTimeout(() => {
            this._objectSearchTimer = null;
            this.applyObjectSearchTerm(this._pendingObjectSearchTerm);
        }, OBJECT_SEARCH_DEBOUNCE_MS);
    }

    handleObjectSearchKeyDown(event) {
        if (event.key === 'Enter') {
            if (this._objectSearchTimer) {
                clearTimeout(this._objectSearchTimer);
                this._objectSearchTimer = null;
            }
            const val = event?.target?.value ?? this._pendingObjectSearchTerm;
            this.applyObjectSearchTerm(val);
        }
    }

    applyObjectSearchTerm(term) {
        const next = typeof term === 'string' ? term : '';
        this._pendingObjectSearchTerm = next;
        this.objectSearchTerm = next;
        this._visibleObjectsLimit = INITIAL_VISIBLE_OBJECTS;
        this.recomputeFilteredObjects();
    }

    handleToggleObjCustomOnly() {
        this.objCustomOnly = !this.objCustomOnly;
        this._visibleObjectsLimit = INITIAL_VISIBLE_OBJECTS;
        this.recomputeFilteredObjects();
    }

    handleShowMoreObjects() {
        this._visibleObjectsLimit += VISIBLE_OBJECTS_STEP;
        this.recomputeFilteredObjects();
    }

    get chipObjCustomOnlyClass() {
        return `filter-chip ${this.objCustomOnly ? 'active' : ''}`;
    }

    get objectCountLabel() {
        const shown = this.filteredObjectsList.length;
        const total = this.totalMatchedObjectsCount;
        if (total > shown) {
            return `Showing ${shown} of ${total} objects`;
        }
        return `${total} objects`;
    }

    get hasMoreFilteredObjects() {
        return this.totalMatchedObjectsCount > this.filteredObjectsList.length;
    }

    get showMoreObjectsLabel() {
        const remaining = Math.max(0, this.totalMatchedObjectsCount - this.filteredObjectsList.length);
        return `Show ${Math.min(VISIBLE_OBJECTS_STEP, remaining)} more (${remaining} remaining)`;
    }

    get hasNoMatchingObjects() {
        return this.hasAnyObjects && this.filteredObjectsList.length === 0;
    }

    recomputeFilteredObjects() {
        const q = (this.objectSearchTerm || '').trim().toLowerCase();
        const source = this._indexedObjects;
        const customOnly = this.objCustomOnly;
        const selectedName = this.selectedMetaObjectName;
        const limit = this._visibleObjectsLimit;

        if (!q && !customOnly) {
            const total = source.length;
            const maxVisible = Math.min(limit, total);
            const visible = [];
            for (let i = 0; i < maxVisible; i++) {
                const o = source[i];
                visible.push({
                    name: o.name,
                    label: o.label,
                    keyPrefix: o.keyPrefix,
                    custom: o.custom,
                    itemClass: `sidebar-item ${o.name === selectedName ? 'selected' : ''}`
                });
            }
            this.totalMatchedObjectsCount = total;
            this.filteredObjectsList = visible;
            return;
        }

        const prefixMatches = [];
        const otherMatches = [];

        for (let i = 0; i < source.length; i++) {
            const o = source[i];
            if (!o || !o.name) continue;
            if (customOnly && !o.custom) continue;
            if (!q) {
                prefixMatches.push(o);
                continue;
            }
            const nameLower = o._nameLower ?? String(o.name).toLowerCase();
            const labelLower = o._labelLower ?? String(o.label || '').toLowerCase();
            const prefixLower = o._prefixLower ?? String(o.keyPrefix || '').toLowerCase();
            if (nameLower.startsWith(q) || labelLower.startsWith(q) || (prefixLower && prefixLower === q)) {
                prefixMatches.push(o);
            } else if (nameLower.includes(q) || labelLower.includes(q) || (prefixLower && prefixLower.includes(q))) {
                otherMatches.push(o);
            }
        }

        const total = prefixMatches.length + otherMatches.length;
        const maxVisible = Math.min(limit, total);
        const visible = [];
        for (let i = 0; i < prefixMatches.length && visible.length < maxVisible; i++) {
            const o = prefixMatches[i];
            visible.push({
                name: o.name,
                label: o.label,
                keyPrefix: o.keyPrefix,
                custom: o.custom,
                itemClass: `sidebar-item ${o.name === selectedName ? 'selected' : ''}`
            });
        }
        for (let i = 0; i < otherMatches.length && visible.length < maxVisible; i++) {
            const o = otherMatches[i];
            visible.push({
                name: o.name,
                label: o.label,
                keyPrefix: o.keyPrefix,
                custom: o.custom,
                itemClass: `sidebar-item ${o.name === selectedName ? 'selected' : ''}`
            });
        }

        this.totalMatchedObjectsCount = total;
        this.filteredObjectsList = visible;
    }

    handleSelectMetadataObject(event) {
        const objName = event.currentTarget.dataset.name;
        if (!objName) return;
        this.selectedMetaObjectName = objName;
        this.recomputeFilteredObjects();
        this.describeSelectedMetadataObject(objName);
    }

    async describeSelectedMetadataObject(objName) {
        if (typeof this.getObjectDescribeFn !== 'function' || !objName) return;
        const seq = ++this._describeSeq;
        this.isDescribingObject = true;
        try {
            const desc = await this.getObjectDescribeFn(objName);
            if (seq !== this._describeSeq || !desc) return;

            const fields = (desc.fields || [])
                .map((f) => {
                    const attrs = [];
                    if (!f.nillable && f.createable) attrs.push('Required');
                    if (f.unique) attrs.push('Unique');
                    if (f.externalId) attrs.push('External ID');
                    if (f.updateable) attrs.push('Editable');
                    if (f.calculated) attrs.push('Formula/Rollup');

                    const activePicklists = (f.picklistValues || []).filter((p) => p.active !== false);
                    const picklistSummary =
                        activePicklists
                            .slice(0, 15)
                            .map((p) => p.value)
                            .join(' | ') + (activePicklists.length > 15 ? ' ...' : '');
                    const label = f.label || f.name;
                    const typeDisplay = formatFieldTypeBadge(f);
                    const calculatedFormula = f.calculatedFormula || '';

                    return {
                        name: f.name,
                        label,
                        type: f.type,
                        typeDisplay,
                        badgeClass: f.calculated ? 'type-badge formula' : f.custom ? 'type-badge custom' : 'type-badge',
                        attributesSummary: attrs.join(', ') || 'Read-Only',
                        calculatedFormula,
                        picklistCount: activePicklists.length,
                        picklistSummary,
                        referenceSummary: (f.referenceTo || []).join(', '),
                        inlineHelpText: f.inlineHelpText || '',
                        _searchText:
                            `${f.name}\n${label}\n${typeDisplay}\n${calculatedFormula}\n${picklistSummary}`.toLowerCase()
                    };
                })
                .sort((a, b) => a.name.localeCompare(b.name));

            const childRelationships = (desc.childRelationships || [])
                .filter((cr) => cr.relationshipName || cr.childSObject)
                .map((cr, idx) => ({
                    key: `${cr.childSObject}_${cr.field}_${idx}`,
                    relationshipName: cr.relationshipName || '(none)',
                    childSObject: cr.childSObject,
                    field: cr.field,
                    cascadeDelete: cr.cascadeDelete ? 'Yes' : 'No'
                }));

            const recordTypes = (desc.recordTypeInfos || []).map((rt) => ({
                name: rt.name,
                developerName: rt.developerName || rt.name,
                recordTypeId: rt.recordTypeId,
                active: rt.active ? 'Yes' : 'No',
                defaultRecordTypeMapping: rt.defaultRecordTypeMapping ? 'Yes' : 'No'
            }));

            this.objectMetadata = {
                name: desc.name,
                label: desc.label,
                keyPrefix: desc.keyPrefix || '',
                fields,
                childRelationships,
                recordTypes
            };
            this._visibleFieldsLimit = INITIAL_VISIBLE_FIELDS;
            this.recomputeFilteredMetaFields();
        } catch (err) {
            if (seq === this._describeSeq) {
                this.showToast('Metadata Describe Error', err.message || String(err), 'error');
            }
        } finally {
            if (seq === this._describeSeq) {
                this.isDescribingObject = false;
            }
        }
    }

    get hasObjectMetadata() {
        return Boolean(this.objectMetadata);
    }
    get isMetaSubFields() {
        return this.metaSubTab === 'fields';
    }
    get isMetaSubChildren() {
        return this.metaSubTab === 'children';
    }
    get isMetaSubRecordTypes() {
        return this.metaSubTab === 'recordTypes';
    }
    get isMetaSubFormula() {
        return this.metaSubTab === 'formula';
    }

    get metadataActionsMenuItems() {
        const items = [
            { id: 'open-import', label: 'Open in Data Import', iconName: 'utility:upload' },
            { id: 'export-csv', label: 'Export Data Dictionary (CSV)', iconName: 'utility:spread' }
        ];
        if (this.canStreamInEventsTab) {
            items.push({
                id: 'open-events',
                label: this.openEventsButtonLabel,
                iconName: 'utility:broadcast',
                dividerBefore: true
            });
        }
        return items;
    }

    handleMetadataActionsMenuSelect(event) {
        const actionId = event.detail?.id;
        if (actionId === 'open-import') {
            this.handleOpenImportFromMetadata();
        } else if (actionId === 'export-csv') {
            this.handleExportMetadataCsv();
        } else if (actionId === 'open-events') {
            this.handleOpenEventsFromMetadata();
        }
    }

    get metaSubFieldsClass() {
        return `oc-seg-item ${this.isMetaSubFields ? 'active' : ''}`;
    }
    get metaSubChildrenClass() {
        return `oc-seg-item ${this.isMetaSubChildren ? 'active' : ''}`;
    }
    get metaSubRecordTypesClass() {
        return `oc-seg-item ${this.isMetaSubRecordTypes ? 'active' : ''}`;
    }
    get metaSubFormulaClass() {
        return `oc-seg-item ${this.isMetaSubFormula ? 'active' : ''}`;
    }

    handleMetaSubTabChange(event) {
        const nextSub = event.currentTarget.dataset.sub;
        this.metaSubTab = nextSub;
        if (nextSub === 'fields') {
            this._syncMetaFieldFilterInput = true;
        }
    }

    handleMetaFieldFilterChange(event) {
        const val = event?.target?.value ?? '';
        this._pendingMetaFieldFilter = val;
        if (this._fieldFilterTimer) {
            clearTimeout(this._fieldFilterTimer);
            this._fieldFilterTimer = null;
        }
        if (val === '') {
            this.applyMetaFieldFilter('');
            return;
        }
        // eslint-disable-next-line @lwc/lwc/no-async-operation
        this._fieldFilterTimer = setTimeout(() => {
            this._fieldFilterTimer = null;
            this.applyMetaFieldFilter(this._pendingMetaFieldFilter);
        }, FIELD_FILTER_DEBOUNCE_MS);
    }

    handleMetaFieldFilterKeyDown(event) {
        if (event.key === 'Enter') {
            if (this._fieldFilterTimer) {
                clearTimeout(this._fieldFilterTimer);
                this._fieldFilterTimer = null;
            }
            const val = event?.target?.value ?? this._pendingMetaFieldFilter;
            this.applyMetaFieldFilter(val);
        }
    }

    applyMetaFieldFilter(term) {
        const next = typeof term === 'string' ? term : '';
        this._pendingMetaFieldFilter = next;
        this.metaFieldFilter = next;
        this._visibleFieldsLimit = INITIAL_VISIBLE_FIELDS;
        this.recomputeFilteredMetaFields();
    }

    handleShowMoreFields() {
        this._visibleFieldsLimit += VISIBLE_FIELDS_STEP;
        this.recomputeFilteredMetaFields();
    }

    get hasMoreFilteredFields() {
        return this.totalMatchedFieldsCount > this.filteredMetaFields.length;
    }

    get showMoreFieldsLabel() {
        const remaining = Math.max(0, this.totalMatchedFieldsCount - this.filteredMetaFields.length);
        return `Show ${Math.min(VISIBLE_FIELDS_STEP, remaining)} more fields (${remaining} remaining)`;
    }

    recomputeFilteredMetaFields() {
        if (!this.objectMetadata || !this.objectMetadata.fields) {
            this.totalMatchedFieldsCount = 0;
            this.filteredMetaFields = [];
            return;
        }
        const q = (this.metaFieldFilter || '').trim().toLowerCase();
        const matched = !q
            ? this.objectMetadata.fields
            : this.objectMetadata.fields.filter((f) =>
                  f._searchText
                      ? f._searchText.includes(q)
                      : f.name.toLowerCase().includes(q) ||
                        f.label.toLowerCase().includes(q) ||
                        f.typeDisplay.toLowerCase().includes(q) ||
                        (f.calculatedFormula && f.calculatedFormula.toLowerCase().includes(q)) ||
                        (f.picklistSummary && f.picklistSummary.toLowerCase().includes(q))
              );
        this.totalMatchedFieldsCount = matched.length;
        this.filteredMetaFields = matched.slice(0, this._visibleFieldsLimit);
    }

    handleGenerateSoqlFromMetadata() {
        if (!this.objectMetadata) return;
        const fields = this.objectMetadata.fields
            .filter((f) => f.type !== 'address' && f.type !== 'location' && f.type !== 'base64')
            .slice(0, 100)
            .map((f) => f.name);
        const q = `SELECT ${fields.join(', ')} FROM ${this.objectMetadata.name} LIMIT 50`;
        this.dispatchEvent(new CustomEvent('openquery', { detail: { query: q } }));
    }

    handleExportMetadataCsv() {
        if (!this.objectMetadata) return;
        const headers = [
            'Field Label',
            'API Name',
            'Type',
            'Attributes',
            'Formula',
            'Picklist Values',
            'References',
            'Help Text'
        ];
        const rows = this.objectMetadata.fields.map((f) => [
            f.label,
            f.name,
            f.typeDisplay,
            f.attributesSummary,
            f.calculatedFormula,
            f.picklistSummary,
            f.referenceSummary,
            f.inlineHelpText
        ]);
        const csv = buildCsvString(headers, rows);
        const result = downloadTextFile(`${this.objectMetadata.name}_DataDictionary.csv`, csv);
        if (result.ok) {
            this.showToast('Download Started', `Downloading ${this.objectMetadata.name}_DataDictionary.csv`, 'success');
        } else {
            this.showToast('Download Failed', result.error || 'Browser blocked file download.', 'error');
        }
    }

    handleOpenImportFromMetadata() {
        if (!this.objectMetadata?.name) return;
        this.dispatchEvent(new CustomEvent('openimport', { detail: { objectName: this.objectMetadata.name } }));
    }

    get isPlatformEventObject() {
        return Boolean(this.objectMetadata?.name && this.objectMetadata.name.endsWith('__e'));
    }

    get isChangeEventObject() {
        return Boolean(this.objectMetadata?.name && this.objectMetadata.name.endsWith('ChangeEvent'));
    }

    get canStreamInEventsTab() {
        return this.isPlatformEventObject || this.isChangeEventObject;
    }

    get openEventsButtonLabel() {
        return this.isPlatformEventObject ? 'Stream / Publish Event' : 'Stream CDC Events';
    }

    handleOpenEventsFromMetadata() {
        const name = this.objectMetadata?.name;
        if (!name) return;
        if (this.isPlatformEventObject) {
            this.dispatchEvent(
                new CustomEvent('openevents', {
                    detail: {
                        channel: `/event/${name}`,
                        channelType: 'platform_event',
                        openPublisher: true,
                        eventApiName: name
                    }
                })
            );
        } else if (this.isChangeEventObject) {
            this.dispatchEvent(
                new CustomEvent('openevents', {
                    detail: {
                        channel: `/data/${name}`,
                        channelType: 'cdc',
                        openPublisher: false
                    }
                })
            );
        }
    }

    async handleTestFormulaInPlayground(event) {
        const formula = event.currentTarget.dataset.formula || '';
        if (!formula) return;
        this.playgroundInitialFormula = formula;
        this.metaSubTab = 'formula';
        await Promise.resolve();
        const pg = this.template.querySelector('c-sf-formula-playground');
        if (pg && typeof pg.loadFormula === 'function') {
            pg.loadFormula(formula, { autoEvaluate: true });
        }
    }

    handleInspectRecordFromFormula(event) {
        const recordId = event.detail && event.detail.recordId;
        if (!recordId) return;
        this.dispatchEvent(new CustomEvent('inspectrecord', { detail: { recordId } }));
    }

    showToast(title, message, variant = 'info') {
        this.dispatchEvent(new ShowToastEvent({ title, message, variant }));
    }
}
