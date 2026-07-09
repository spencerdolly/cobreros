/* =============================================
   API Client — Fetch wrapper with error handling
   ============================================= */

const API = {
    base: '/api',

    async _fetch(path, options = {}) {
        const url = this.base + path;
        const config = {
            headers: { 'Content-Type': 'application/json' },
            ...options,
        };
        if (config.body && typeof config.body === 'object') {
            config.body = JSON.stringify(config.body);
        }
        try {
            const res = await fetch(url, config);
            if (!res.ok) {
                const err = await res.json().catch(() => ({ error: res.statusText }));
                throw new Error(err.error || `HTTP ${res.status}`);
            }
            if (res.status === 204) return null;
            return await res.json();
        } catch (e) {
            if (e.message === 'Failed to fetch' || e.name === 'TypeError') {
                throw new Error('Network error — are you offline?');
            }
            throw e;
        }
    },

    // Health
    health() { return this._fetch('/health'); },

    // Shifts
    createShift(data) { return this._fetch('/shifts', { method: 'POST', body: data }); },
    getActiveShift() { return this._fetch('/shifts/active'); },
    addOperator(shiftId, operator) { return this._fetch(`/shifts/${shiftId}/operators`, { method: 'POST', body: { operator } }); },
    clockOutOperator(shiftId, opId, data) { return this._fetch(`/shifts/${shiftId}/operators/${opId}/clockout`, { method: 'PUT', body: data || {} }); },
    overrideOperator(shiftId, opId, data) { return this._fetch(`/shifts/${shiftId}/operators/${opId}`, { method: 'PUT', body: data }); },
    endShift(shiftId) { return this._fetch(`/shifts/${shiftId}/end`, { method: 'PUT' }); },
    getShiftRemarks(shiftId) { return this._fetch(`/shifts/${shiftId}/remarks`); },
    addShiftRemark(shiftId, data) { return this._fetch(`/shifts/${shiftId}/remarks`, { method: 'POST', body: data }); },
    deleteShiftRemark(shiftId, remarkId) { return this._fetch(`/shifts/${shiftId}/remarks/${remarkId}`, { method: 'DELETE' }); },

    // Repairs
    createRepair(data) { return this._fetch('/repairs', { method: 'POST', body: data }); },
    getRepair(id) { return this._fetch(`/repairs/${id}`); },
    updateRepair(id, data) { return this._fetch(`/repairs/${id}`, { method: 'PUT', body: data }); },
    deleteRepair(id) { return this._fetch(`/repairs/${id}`, { method: 'DELETE' }); },
    listRepairs(params = {}) {
        const qs = new URLSearchParams(params).toString();
        return this._fetch('/repairs' + (qs ? '?' + qs : ''));
    },
    getRepairLots(colour) { return this._fetch(`/repairs/lots${colour ? '?colour=' + encodeURIComponent(colour) : ''}`); },
    checkDuplicate(lot, slab) { return this._fetch(`/repairs/check-duplicate?lot_number=${encodeURIComponent(lot)}&slab_number=${encodeURIComponent(slab)}`); },
    getRepairOperators(params = {}) {
        const qs = new URLSearchParams(params).toString();
        return this._fetch('/repairs/operators' + (qs ? '?' + qs : ''));
    },

    // Colours
    getColours(q = '') { return this._fetch(`/colours?q=${encodeURIComponent(q)}`); },

    // Operators
    getOperators() { return this._fetch('/operators'); },
    createOperator(data) { return this._fetch('/operators', { method: 'POST', body: data }); },
    deleteOperator(id) { return this._fetch(`/operators/${id}`, { method: 'DELETE' }); },

    // Unrepairable
    createUnrepairable(data) { return this._fetch('/unrepairable', { method: 'POST', body: data }); },
    listUnrepairable(params = {}) {
        const qs = new URLSearchParams(params).toString();
        return this._fetch('/unrepairable' + (qs ? '?' + qs : ''));
    },
    updateUnrepairable(id, data) { return this._fetch(`/unrepairable/${id}`, { method: 'PUT', body: data }); },
    deleteUnrepairable(id) { return this._fetch(`/unrepairable/${id}`, { method: 'DELETE' }); },

    // Tasks
    createTaskRecord(data) { return this._fetch('/tasks', { method: 'POST', body: data }); },
    listTaskRecords(params) {
        const q = Object.entries(params || {}).filter(([,v]) => v).map(([k,v]) => `${k}=${encodeURIComponent(v)}`).join('&');
        return this._fetch(`/tasks${q ? '?' + q : ''}`);
    },

    // Shift Downtime
    listDowntime(shiftId) { return this._fetch(`/shifts/${shiftId}/downtime`); },
    addDowntime(shiftId, data) { return this._fetch(`/shifts/${shiftId}/downtime`, { method: 'POST', body: data }); },
    deleteDowntime(shiftId, dtId) { return this._fetch(`/shifts/${shiftId}/downtime/${dtId}`, { method: 'DELETE' }); },

    // Communication Log
    listCommLog(limit) { return this._fetch(`/comm-log${limit ? '?limit=' + limit : ''}`); },
    createCommLog(data) { return this._fetch('/comm-log', { method: 'POST', body: data }); },
    deleteCommLog(id) { return this._fetch(`/comm-log/${id}`, { method: 'DELETE' }); },
    commLogUnreadCount(operator) { return this._fetch(`/comm-log/unread-count?operator=${encodeURIComponent(operator)}`); },
    commLogMarkRead(operator) { return this._fetch('/comm-log/mark-read', { method: 'POST', body: { operator } }); },

    // Maintenance Log
    listMaintenance(params) { return this._fetch(`/maintenance${params && params.issue_type ? '?issue_type=' + params.issue_type : ''}`); },
    createMaintenance(data) { return this._fetch('/maintenance', { method: 'POST', body: data }); },
    updateMaintenance(id, data) { return this._fetch(`/maintenance/${id}`, { method: 'PUT', body: data }); },
    deleteMaintenance(id) { return this._fetch(`/maintenance/${id}`, { method: 'DELETE' }); },

    // Edit log
    getEditLog(table, recordId) { return this._fetch(`/edit-log?table=${table}&record_id=${recordId}`); },

    // Sync
    syncOffline(items) { return this._fetch('/sync', { method: 'POST', body: { items } }); },

    // Stats
    getStats(date) { return this._fetch(`/stats${date ? '?date=' + date : ''}`); },

    // Backup
    createBackup() { return this._fetch('/backup', { method: 'POST' }); },
    getBackupStatus() { return this._fetch('/backup/status'); },

    // Label Scanning
    async scanLabel(imageFile) {
        const form = new FormData();
        form.append('image', imageFile);
        const res = await fetch(this.base + '/scan-label', { method: 'POST', body: form });
        if (!res.ok) {
            const err = await res.json().catch(() => ({ error: res.statusText }));
            throw new Error(err.error || `HTTP ${res.status}`);
        }
        return await res.json();
    },

    // Feedback
    submitFeedback(data) { return this._fetch('/feedback', { method: 'POST', body: data }); },

    // Excel Sync
    triggerExcelSync() { return this._fetch('/excel-sync', { method: 'POST' }); },
    syncWeeklyReport() { return this._fetch('/excel-sync/weekly-report', { method: 'POST' }); },
    resetWeeklyReport() { return this._fetch('/excel-sync/reset-weekly', { method: 'POST' }); },
    syncCommLog() { return this._fetch('/excel-sync/comm-log', { method: 'POST' }); },
    syncMaintenance(mode) { return this._fetch('/excel-sync/maintenance', { method: 'POST', body: { mode: mode || 'two_way' } }); },
    resetSync(syncType) { return this._fetch('/excel-sync/reset', { method: 'POST', body: { sync_type: syncType } }); },
    getExcelSyncStatus() { return this._fetch('/excel-sync/status'); },
    getExcelSyncConfig() { return this._fetch('/excel-sync/config'); },
    updateExcelSyncConfig(data) { return this._fetch('/excel-sync/config', { method: 'PUT', body: data }); },
};
