/* =============================================
   Offline Sync — IndexedDB queue + connectivity
   ============================================= */

const OfflineSync = {
    db: null,
    DB_NAME: 'cobreros_offline',
    DB_VERSION: 1,
    STORE_NAME: 'queue',
    isOnline: navigator.onLine,
    pendingCount: 0,
    _listeners: [],

    async init() {
        this.db = await this._openDB();
        this.isOnline = navigator.onLine;

        window.addEventListener('online', () => {
            this.isOnline = true;
            this._updateIndicator();
            this.flush();
        });

        window.addEventListener('offline', () => {
            this.isOnline = false;
            this._updateIndicator();
        });

        // Check pending count
        await this._refreshCount();
        this._updateIndicator();

        // Periodic health check
        setInterval(() => this._healthCheck(), 15000);
    },

    async _openDB() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains(this.STORE_NAME)) {
                    const store = db.createObjectStore(this.STORE_NAME, { keyPath: 'offline_id' });
                    store.createIndex('created', 'created_at');
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    async enqueue(type, data) {
        const offline_id = (crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)));
        data.offline_id = offline_id;

        const item = {
            offline_id,
            type,
            data,
            created_at: new Date().toISOString(),
        };

        // Try to send directly first
        if (this.isOnline) {
            try {
                if (type === 'repair') {
                    const result = await API.createRepair(data);
                    return { synced: true, result };
                } else if (type === 'unrepairable') {
                    const result = await API.createUnrepairable(data);
                    return { synced: true, result };
                }
            } catch (e) {
                // Fall through to offline queue
            }
        }

        // Queue in IndexedDB
        await this._put(item);
        await this._refreshCount();
        this._updateIndicator();
        return { synced: false, offline_id };
    },

    async _put(item) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).put(item);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    },

    async _getAll() {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(this.STORE_NAME, 'readonly');
            const req = tx.objectStore(this.STORE_NAME).getAll();
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    },

    async _delete(offline_id) {
        return new Promise((resolve, reject) => {
            const tx = this.db.transaction(this.STORE_NAME, 'readwrite');
            tx.objectStore(this.STORE_NAME).delete(offline_id);
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
        });
    },

    async _refreshCount() {
        return new Promise((resolve) => {
            const tx = this.db.transaction(this.STORE_NAME, 'readonly');
            const req = tx.objectStore(this.STORE_NAME).count();
            req.onsuccess = () => {
                this.pendingCount = req.result;
                resolve(req.result);
            };
            req.onerror = () => { this.pendingCount = 0; resolve(0); };
        });
    },

    async flush() {
        if (!this.isOnline) return;

        const items = await this._getAll();
        if (items.length === 0) return;

        try {
            const result = await API.syncOffline(items.map(i => ({
                type: i.type,
                data: i.data,
            })));

            // Remove synced items
            for (const r of (result.results || [])) {
                if (r.status === 'created' || r.status === 'duplicate') {
                    await this._delete(r.offline_id);
                }
            }

            await this._refreshCount();
            this._updateIndicator();

            if (this.pendingCount === 0) {
                App.showToast('All offline items synced');
            }
        } catch (e) {
            console.error('Sync failed:', e);
        }
    },

    async _healthCheck() {
        try {
            await API.health();
            if (!this.isOnline) {
                this.isOnline = true;
                this._updateIndicator();
                this.flush();
            }
        } catch {
            this.isOnline = false;
            this._updateIndicator();
        }
    },

    _updateIndicator() {
        const dot = document.getElementById('sync-indicator');
        if (!dot) return;

        if (!this.isOnline) {
            dot.className = 'sync-dot red';
            dot.title = 'Offline';
        } else if (this.pendingCount > 0) {
            dot.className = 'sync-dot yellow';
            dot.title = `${this.pendingCount} pending sync`;
        } else {
            dot.className = 'sync-dot green';
            dot.title = 'Online';
        }
    },

    onChange(fn) {
        this._listeners.push(fn);
    },
};
