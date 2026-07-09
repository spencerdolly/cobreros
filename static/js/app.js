/* =============================================
   COBREROS SPA — Router, Screens, State
   ============================================= */

// ---- Slab image lookup ----
// Maps colour names to available slab image files
const SLAB_IMAGES = {
    'alpine': 'Alpine.webp',
    'aurora': 'Aurora.webp',
    'cascade': 'Cascade.webp',
    'meridian': 'Meridian.webp',
    'monsoon': 'Monsoon.webp',
    'slate': 'Slate.png',
    'summit': 'Summit.webp',
    'tundra': 'Tundra.webp',
};
function slabImageUrl(colour) {
    if (!colour) return null;
    const file = SLAB_IMAGES[colour.trim().toLowerCase()];
    return file ? '/static/img/slabs/' + file : null;
}

// ---- Defect codes ----
const DEFECT_CODES = [
    { code: 'C', label: 'C \u2014 Contamination' },
    { code: 'CB', label: 'CB \u2014 Contamination (Black)' },
    { code: 'DS', label: 'DS \u2014 Dry Spot' },
    { code: 'FM', label: 'FM \u2014 Foreign Material' },
    { code: 'OC', label: 'OC \u2014 Overchip' },
    { code: 'ST', label: 'ST \u2014 Stain' },
    { code: 'TR', label: 'TR \u2014 Tearing' },
    { code: 'VB', label: 'VB \u2014 Vein Blotch' },
    { code: 'VP', label: 'VP \u2014 Vein Pitting' },
    { code: 'VT', label: 'VT \u2014 Vein Tearing' },
    { code: 'NC', label: 'NC \u2014 Non-Compaction' },
    { code: 'PB', label: 'PB \u2014 Pigment Blotch' },
    { code: 'CL', label: 'CL \u2014 Cloudy (Micro N/C)' },
    { code: 'SB', label: 'SB \u2014 Spot Blotch' },
    { code: 'PO', label: 'PO \u2014 Polish Mark Scratch' },
    { code: 'SCR', label: 'SCR \u2014 Scratches' },
    { code: 'CM', label: 'CM \u2014 Calibrator Marks' },
    { code: 'ETC', label: 'ETC' },
    { code: 'RM', label: 'RM \u2014 Repair Mark' },
    { code: 'CKS', label: 'CKS \u2014 Crack' },
];

// Top 10 defects alphabetized \u2014 two rows of 5 on phone
const TOP_DEFECTS = ['C', 'CB', 'DS', 'FM', 'OC', 'PB', 'SB', 'ST', 'VB', 'VP'];

// Defect slot colours matching Step 4 diagram
const DEFECT_SLOT_COLOURS = ['#e74c3c', '#3498db', '#27ae60'];

const UNREPAIRABLE_REASONS = [
    'Defect(s) too big',
    'Too many defects',
];

// ---- Global State ----
const AppState = {
    _data: {
        activeShift: null,
        currentRoute: '',
    },
    _listeners: [],

    get(key) { return this._data[key]; },

    set(key, value) {
        this._data[key] = value;
        this._notify(key, value);
    },

    onChange(fn) { this._listeners.push(fn); },

    _notify(key, value) {
        this._listeners.forEach(fn => fn(key, value));
    }
};

// ---- Router ----
const Router = {
    routes: {},

    register(path, handler) {
        this.routes[path] = handler;
    },

    start() {
        window.addEventListener('hashchange', () => this._resolve());
        this._resolve();
    },

    _resolve() {
        const hash = location.hash.slice(1) || '/';
        const root = document.getElementById('app-root');

        // Find matching route
        let handler = null;
        let params = {};

        for (const [pattern, h] of Object.entries(this.routes)) {
            const match = this._match(pattern, hash);
            if (match) {
                handler = h;
                params = match;
                break;
            }
        }

        if (!handler) {
            handler = this.routes['/'] || (() => { root.innerHTML = '<p>Not found</p>'; });
        }

        // Update nav
        document.querySelectorAll('.nav-item').forEach(el => {
            el.classList.toggle('active', el.getAttribute('href') === '#' + hash ||
                (hash.startsWith('/' + el.dataset.route) && el.dataset.route !== 'home') ||
                (hash === '/' && el.dataset.route === 'home'));
        });

        // Hide bottom nav during wizard steps
        const nav = document.getElementById('bottom-nav');
        if (nav) {
            const isWizard = hash.startsWith('/slab/step') || hash === '/slab/mark' || hash.startsWith('/task/');
            nav.style.display = isWizard ? 'none' : '';
        }

        // Redirect to home if logged out and trying to access a protected route
        const _publicRoutes = ['/', '/log', '/settings', '/comm-log', '/log/unrepairable'];
        const shift = AppState.get('activeShift');
        const loggedIn = shift && shift.is_active;
        if (!loggedIn && !_publicRoutes.includes(hash)) {
            location.hash = '/';
            return;
        }

        AppState.set('currentRoute', hash);
        root.innerHTML = '';
        handler(root, params);
    },

    _match(pattern, hash) {
        const patternParts = pattern.split('/');
        const hashParts = hash.split('/');
        if (patternParts.length !== hashParts.length) return null;

        const params = {};
        for (let i = 0; i < patternParts.length; i++) {
            if (patternParts[i].startsWith(':')) {
                params[patternParts[i].slice(1)] = hashParts[i];
            } else if (patternParts[i] !== hashParts[i]) {
                return null;
            }
        }
        return params;
    },

    navigate(path) {
        location.hash = path;
    }
};

// ---- Device Operator (multi-device session) ----
// Each device remembers which operator is using it so page refresh
// doesn't lose context and remarks/slabs use the correct name.
function getMyOperator() {
    return localStorage.getItem('myOperator') || null;
}
function setMyOperator(operatorName) {
    if (operatorName) localStorage.setItem('myOperator', operatorName);
    else localStorage.removeItem('myOperator');
}

// ---- App ----
const App = {
    async init() {
        await OfflineSync.init();
        await this.refreshShift();
        this.applyTheme();
        Router.start();

        // Poll for shift changes every 30s so login syncs across devices
        setInterval(() => this.refreshShift(), 30000);

        // Server health check — show offline banner when server unreachable
        this._serverOnline = true;
        setInterval(() => this._checkHealth(), 12000);
    },

    async _checkHealth() {
        const banner = document.getElementById('offline-banner');
        try {
            await fetch('/api/health', { signal: AbortSignal.timeout(5000) });
            if (!this._serverOnline) {
                this._serverOnline = true;
                if (banner) banner.classList.add('hidden');
                this.showToast('Reconnected');
            }
        } catch {
            if (this._serverOnline) {
                this._serverOnline = false;
                if (banner) banner.classList.remove('hidden');
            }
        }
    },

    applyTheme() {
        const user = getMyOperator();
        const themeKey = user ? 'theme_' + user : 'theme_default';
        const theme = localStorage.getItem(themeKey) || 'light';
        document.documentElement.setAttribute('data-theme', theme);
    },

    async refreshShift() {
        try {
            const shift = await API.getActiveShift();
            const prev = AppState.get('activeShift');
            const wasLoggedIn = prev && prev.is_active;
            const nowLoggedIn = shift && shift.is_active;
            AppState.set('activeShift', shift);
            this._updateShiftBadge(shift);

            // Detect if this device's operator was clocked out by another device
            const myOp = getMyOperator();
            if (myOp && nowLoggedIn) {
                const stillActive = (shift.operators || []).some(o => o.operator === myOp && !o.clock_out);
                if (!stillActive) {
                    setMyOperator(null);
                    this.showToast('You were clocked out');
                    this.applyTheme();
                    if (AppState.get('currentRoute') === '/') Router._resolve();
                    return;
                }
            }
            // If shift ended entirely, clear device operator
            if (myOp && !nowLoggedIn) {
                setMyOperator(null);
            }

            // If login state changed, apply theme and re-render home
            if (wasLoggedIn !== nowLoggedIn) {
                this.applyTheme();
                if (AppState.get('currentRoute') === '/') Router._resolve();
            }
        } catch (e) {
            console.error('Failed to load shift:', e);
            // Trigger offline indicator immediately instead of waiting for health check
            const banner = document.getElementById('offline-banner');
            if (this._serverOnline) {
                this._serverOnline = false;
                if (banner) banner.classList.remove('hidden');
            }
        }
    },

    _updateShiftBadge(shift) {
        const badge = document.getElementById('shift-badge');
        if (!badge) return;
        if (shift && shift.is_active) {
            const myOp = getMyOperator();
            const label = myOp ? myOp.split(' ')[0] : 'Logged In';
            badge.textContent = label;
            badge.className = 'shift-badge active';
            badge.classList.remove('hidden');
        } else {
            badge.textContent = '';
            badge.className = 'shift-badge hidden';
        }
    },

    showToast(message, duration) {
        const existing = document.querySelector('.toast');
        if (existing) existing.remove();
        const toast = document.createElement('div');
        toast.className = 'toast';
        toast.textContent = message;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), duration || 3000);
    },

    showModal(title, contentHtml, onClose) {
        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop';
        backdrop.innerHTML = `
            <div class="modal-content">
                <div class="modal-title">${title}</div>
                <div class="modal-body">${contentHtml}</div>
                <button class="btn btn-outline btn-block mt-12" id="modal-close-btn">Close</button>
            </div>
        `;
        document.body.appendChild(backdrop);

        // Push history state so back button closes modal
        history.pushState({ modal: true }, '');

        let closed = false;
        const close = () => {
            if (closed) return;
            closed = true;
            backdrop.remove();
            window.removeEventListener('popstate', onPop);
            if (onClose) onClose();
        };

        const onPop = (e) => {
            if (!closed) close();
        };
        window.addEventListener('popstate', onPop);

        backdrop.querySelector('#modal-close-btn').addEventListener('click', () => {
            history.back();  // triggers popstate → close
        });
        backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) history.back();
        });

        return { close, el: backdrop.querySelector('.modal-content') };
    }
};

// ---- Helper: create form HTML ----
function defectOptions(selected) {
    let html = '<option value="">-- Select --</option>';
    DEFECT_CODES.forEach(d => {
        html += `<option value="${d.code}" ${selected === d.code ? 'selected' : ''}>${d.label}</option>`;
    });
    html += `<option value="__custom">Other (type code)</option>`;
    return html;
}

function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function _daysAgo(n) {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

// Auto Excel sync + DB backup on shift end
async function _onShiftEnd() {
    const warnings = [];
    try {
        await API.triggerExcelSync();
    } catch (e) {
        console.warn('Auto Repair Log sync failed:', e.message);
        warnings.push('Repair Log sync failed' + (e.message && e.message.includes('ermission') ? ' — close Excel first' : ''));
    }
    try {
        await API.syncWeeklyReport();
    } catch (e) {
        console.warn('Auto Weekly Report sync failed:', e.message);
        warnings.push('Weekly Report sync failed' + (e.message && e.message.includes('ermission') ? ' — close Excel first' : ''));
    }
    try {
        await API.createBackup();
    } catch (e) {
        console.warn('Auto backup failed:', e.message);
    }
    if (warnings.length) {
        App.showToast(warnings.join('. ') + '. Retry from Settings.', 6000);
    }
}

// ---- Hours prompt modal for clock-out ----
function showHoursModal(operators, submitLabel, onSubmit) {
    const isMulti = operators.length > 1;
    const content = operators.map(o => {
        const firstName = o.operator.split('(')[0].trim().split(' ')[0];
        const slabs = o.slabs || 0;
        return `
            <div style="${isMulti ? 'padding:10px 0;border-bottom:1px solid var(--border)' : 'text-align:center'}">
                ${isMulti
                    ? `<div class="flex justify-between items-center mb-6"><strong>${firstName}</strong><span class="text-muted" style="font-size:13px">${slabs} slab${slabs !== 1 ? 's' : ''}</span></div>`
                    : `<p style="font-size:18px;margin:0 0 2px"><strong>${firstName}</strong></p>
                       <p style="color:var(--text-muted);margin:0 0 16px">${slabs} slab${slabs !== 1 ? 's' : ''} repaired</p>
                       <label class="form-label">Hours worked</label>`}
                <div style="display:flex;gap:6px;align-items:center;${isMulti ? '' : 'justify-content:center;margin-bottom:8px'}">
                    ${[4, 6, 8, 10, 12].map(h =>
                        `<button class="btn btn-sm btn-outline hours-quick" data-op="${o.id}" data-hours="${h}">${h}</button>`
                    ).join('')}
                    <input type="number" class="form-input hours-input" data-op="${o.id}" step="0.5" min="0" max="24"
                        style="width:${isMulti ? '55px' : '80px'};text-align:center;${isMulti ? '' : 'font-size:20px'}" placeholder="${isMulti ? 'Hrs' : ''}">
                </div>
            </div>`;
    }).join('');

    // Use simple DOM overlay — no history manipulation to avoid router conflicts
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">${operators.length === 1 ? 'Log Out' : 'Hours Worked'}</div>
            <div class="modal-body">
                ${content}
                <button class="btn ${submitLabel.includes('End') ? 'btn-danger' : 'btn-primary'} btn-block mt-12" id="hours-submit">Next</button>
                <button class="btn btn-outline btn-block mt-8" id="hours-skip" style="font-size:14px;color:var(--text-muted)">Skip (no hours)</button>
            </div>
            <button class="btn btn-outline btn-block mt-12" id="hours-cancel">Cancel</button>
        </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    backdrop.querySelector('#hours-cancel').addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    const el = backdrop.querySelector('.modal-content');

    // Quick-pick buttons fill the input and highlight
    el.querySelectorAll('.hours-quick').forEach(btn => {
        btn.addEventListener('click', () => {
            const input = el.querySelector(`.hours-input[data-op="${btn.dataset.op}"]`);
            input.value = btn.dataset.hours;
            el.querySelectorAll(`.hours-quick[data-op="${btn.dataset.op}"]`).forEach(b => {
                b.className = 'btn btn-sm btn-outline hours-quick';
            });
            btn.classList.remove('btn-outline');
            btn.classList.add('btn-primary');
        });
    });

    // Skip — log out without recording hours
    el.querySelector('#hours-skip').addEventListener('click', () => {
        const result = {};
        for (const o of operators) {
            result[o.id] = null;
        }
        close();
        onSubmit(result);
    });

    el.querySelector('#hours-submit').addEventListener('click', () => {
        const result = {};
        for (const o of operators) {
            const input = el.querySelector(`.hours-input[data-op="${o.id}"]`);
            const val = parseFloat(input?.value);
            if (!val || val <= 0) {
                App.showToast(`Enter hours for ${o.operator.split('(')[0].trim()}`);
                if (input) input.focus();
                return;
            }
            result[o.id] = val;
        }
        close();
        onSubmit(result);
    });
}

// ---- Shift summary modal before final logout ----
function showShiftSummary(operators, hours, isEndShift, onConfirm) {
    const shift = AppState.get('activeShift');
    const shiftTasks = JSON.parse(localStorage.getItem('shiftTasks_' + (shift && shift.id || '')) || '{}');
    const dutyDone = shiftTasks.dutyChecklist || false;
    const craneDone = shiftTasks.craneInspection || false;

    // Build operator summary rows
    const opRows = operators.map(o => {
        const firstName = o.operator.split('(')[0].trim().split(' ')[0];
        const initials = o.operator.includes('(') ? o.operator.split('(')[1].split(')')[0] : '';
        const slabs = o.slabs || 0;
        const h = hours[o.id] || 0;
        return `<div class="flex justify-between" style="padding:6px 0;border-bottom:1px solid var(--border)">
            <span><strong>${firstName}</strong> <span class="text-muted">(${initials})</span></span>
            <span>${h} hrs &middot; ${slabs} slab${slabs !== 1 ? 's' : ''}</span>
        </div>`;
    }).join('');

    // Task reminders
    const taskReminders = [];
    if (!dutyDone) taskReminders.push({ label: 'Duty Checklist', href: '#/task/duties' });
    if (!craneDone) taskReminders.push({ label: 'Crane Inspection', href: '#/task/crane' });

    const taskHtml = taskReminders.length > 0
        ? `<div style="background:rgba(255,180,0,0.1);border:1px solid rgba(255,180,0,0.35);border-radius:8px;padding:10px 12px;margin-top:12px">
            <p style="margin:0 0 6px;font-weight:600;font-size:13px;color:var(--text)">Incomplete Tasks</p>
            ${taskReminders.map(t =>
                `<a href="${t.href}" style="display:flex;align-items:center;gap:6px;padding:4px 0;font-size:13px;color:var(--primary);text-decoration:none" onclick="history.back()">
                    <span style="color:orange">&#9888;</span> ${t.label} <span style="opacity:0.4">&rsaquo;</span>
                </a>`
            ).join('')}
           </div>`
        : `<div style="background:rgba(40,180,80,0.1);border:1px solid rgba(40,180,80,0.3);border-radius:8px;padding:10px 12px;margin-top:12px;font-size:13px;color:var(--text)">
            <span style="color:#28b450">&#10003;</span> All tasks completed
           </div>`;

    const totalSlabs = operators.reduce((sum, o) => sum + (o.slabs || 0), 0);
    const totalHours = operators.reduce((sum, o) => sum + (hours[o.id] || 0), 0);

    // Simple DOM overlay — no history manipulation
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">Shift Summary</div>
            <div class="modal-body">
                <div style="text-align:center;margin-bottom:12px">
                    <div style="display:flex;justify-content:center;gap:24px">
                        <div><div style="font-size:28px;font-weight:700">${totalSlabs}</div><div class="text-muted" style="font-size:12px">Slabs</div></div>
                        <div><div style="font-size:28px;font-weight:700">${totalHours}</div><div class="text-muted" style="font-size:12px">Hours</div></div>
                    </div>
                </div>
                ${operators.length > 1 ? `<div style="margin-bottom:4px">${opRows}</div>` : ''}
                ${taskHtml}
                <button class="btn ${isEndShift ? 'btn-danger' : 'btn-primary'} btn-block mt-12" id="summary-confirm">${isEndShift ? 'End Shift' : 'Log Out'}</button>
            </div>
            <button class="btn btn-outline btn-block mt-12" id="summary-cancel">Cancel</button>
        </div>
    `;
    document.body.appendChild(backdrop);

    const close = () => backdrop.remove();
    backdrop.querySelector('#summary-cancel').addEventListener('click', close);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

    backdrop.querySelector('#summary-confirm').addEventListener('click', () => {
        close();
        onConfirm();
    });
}

function _gradeClass(grade) {
    if (!grade) return '';
    const g = grade.toLowerCase();
    if (g === 'pass') return 'pass';
    if (g.includes('fail') || g.includes('non-repair')) return 'purple';
    if (g === 'repair mark') return 'repair-mark';
    if (g === 'unrepairable') return 'blue';
    if (g === 'n/a') return 'na';
    return 'neutral';
}

// =============================================
// SCREEN: HOME
// =============================================
Router.register('/', async (root) => {
    root.innerHTML = '<div class="spinner"></div>';

    // Always refresh shift from server so login syncs across devices
    await App.refreshShift();
    const shift = AppState.get('activeShift');
    const loggedIn = shift && shift.is_active;
    let stats;
    try {
        stats = await API.getStats();
    } catch {
        stats = { today_repairs: 0, today_unrepairable: 0, week_repairs: 0, month_repairs: 0 };
    }

    root.innerHTML = '';

    if (loggedIn) {
        // Bug 2 fix: check server for completed checklists (not just localStorage)
        let serverTaskTypes = [];
        try {
            const recs = await API.listTaskRecords({ shift_id: shift.id });
            serverTaskTypes = recs.map(r => r.task_type);
            // Also sync to localStorage so checklist page sees it
            const lsKey = 'shiftTasks_' + shift.id;
            const shiftTasks = JSON.parse(localStorage.getItem(lsKey) || '{}');
            if (serverTaskTypes.includes('dutyChecklist')) shiftTasks.dutyChecklist = true;
            if (serverTaskTypes.includes('craneInspection')) shiftTasks.craneInspection = true;
            localStorage.setItem(lsKey, JSON.stringify(shiftTasks));
        } catch {}
        root.innerHTML += renderLoggedIn(shift, stats);
    } else {
        // Logged-out landing
        root.innerHTML += `
            <div class="home-landing">
                <div class="home-logo-wrap">
                    <img src="/static/img/cobreros-logo-clear.png" alt="Cobreros" class="home-logo">
                    <span class="home-logo-text">COBREROS</span>
                    <span class="home-logo-sub">Repair Logging System</span>
                </div>
                <button class="btn btn-primary btn-lg btn-block" id="login-btn">Log In</button>
                <a href="#/log" class="btn btn-outline btn-block" style="margin-top:8px">View Records</a>
            </div>
        `;
    }

    // Event: login
    const loginBtn = document.getElementById('login-btn');
    if (loginBtn) {
        loginBtn.addEventListener('click', () => showLoginModal());
    }

    // Event: log out (hours → summary → confirm)
    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', async () => {
            const activeOps = (shift.operators || []).filter(o => !o.clock_out);
            // Always show picker with individual logout + end shift option
            const opBtns = activeOps.map(o =>
                `<button class="btn btn-outline btn-block mb-8 logout-op-btn" data-op-id="${o.id}" style="text-align:left;padding:12px 16px">
                    Clock out <strong>${o.operator}</strong>
                </button>`
            ).join('');
            App.showModal('Who is logging out?', `
                ${opBtns}
                <button class="btn btn-danger btn-block mt-8" id="end-shift-all-btn" style="padding:12px 16px">End Shift (log out everyone)</button>
            `);
            document.querySelectorAll('.logout-op-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const opId = parseInt(btn.dataset.opId);
                    const op = activeOps.find(o => o.id === opId);
                    history.back(); // close picker modal
                    setTimeout(() => {
                        showHoursModal([op], 'Clock Out', async (hours) => {
                            try {
                                const updated = await API.clockOutOperator(shift.id, op.id, { hours_worked: hours[op.id] });
                                // If this device's operator clocked out, clear device session
                                if (op.operator === getMyOperator()) setMyOperator(null);
                                AppState.set('activeShift', updated);
                                App._updateShiftBadge(updated);
                                App.applyTheme();
                                Router._resolve();
                            } catch (e) { App.showToast('Error: ' + e.message); }
                        });
                    }, 200);
                });
            });
            const endAllBtn = document.getElementById('end-shift-all-btn');
            if (endAllBtn) {
                endAllBtn.addEventListener('click', () => {
                    history.back(); // close picker modal
                    setTimeout(() => {
                        showHoursModal(activeOps, 'End Shift', (hours) => {
                            showShiftSummary(activeOps, hours, true, async () => {
                                try {
                                    for (const op of activeOps) {
                                        await API.clockOutOperator(shift.id, op.id, { hours_worked: hours[op.id] });
                                    }
                                    await API.endShift(shift.id);
                                    await _onShiftEnd();
                                    setMyOperator(null);
                                    AppState.set('activeShift', null);
                                    App._updateShiftBadge(null);
                                    App.applyTheme();
                                    Router._resolve();
                                } catch (e) { App.showToast('Error: ' + e.message); }
                            });
                        });
                    }, 200);
                });
            }
        });
    }

    // Event: add tech
    const addTechBtn = document.getElementById('add-tech-btn');
    if (addTechBtn) {
        addTechBtn.addEventListener('click', () => showAddTechModal(shift));
    }


    // Shift Remarks
    const remarksList = document.getElementById('shift-remarks-list');
    const remarkInput = document.getElementById('shift-remark-input');

    async function loadRemarks() {
        if (!remarksList || !shift) return;
        try {
            const remarks = await API.getShiftRemarks(shift.id);
            if (remarks.length === 0) {
                remarksList.innerHTML = '<p class="text-muted" style="font-size:12px;margin:0">No remarks yet.</p>';
                return;
            }
            remarksList.innerHTML = remarks.map(r => {
                const initials = r.operator && r.operator.includes('(') ? r.operator.split('(')[1].split(')')[0] : '';
                const isDowntime = (r.remark || '').includes('DOWNTIME:');
                const bg = isDowntime ? 'background:color-mix(in srgb, var(--warning) 15%, transparent);border-radius:6px;padding:6px 8px;margin:2px 0;' : 'padding:4px 0;';
                return `<div class="flex justify-between items-center" style="${bg}border-bottom:1px solid var(--border);font-size:13px">
                    <span><strong>${initials}</strong> ${r.remark}</span>
                    <button class="btn btn-sm del-remark-btn" data-id="${r.id}" style="padding:2px 6px;font-size:11px;opacity:0.5">&times;</button>
                </div>`;
            }).join('');
            remarksList.querySelectorAll('.del-remark-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    try {
                        await API.deleteShiftRemark(shift.id, btn.dataset.id);
                        loadRemarks();
                    } catch (e) { App.showToast('Error: ' + e.message); }
                });
            });
        } catch {}
    }
    if (remarksList) loadRemarks();

    // Notes & Actions — unified type selector + submit
    let noteType = 'remark';
    const typeBtns = document.querySelectorAll('.note-type-btn');
    const noteSubmitBtn = document.getElementById('note-submit-btn');

    typeBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            typeBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            noteType = btn.dataset.type;
            // Update placeholder and submit button based on type
            if (noteType === 'downtime') {
                remarkInput.placeholder = 'Describe downtime...';
                noteSubmitBtn.textContent = 'Log Downtime';
            } else if (noteType === 'comm') {
                remarkInput.placeholder = 'Message for the team...';
                noteSubmitBtn.textContent = 'Post to Comm Log';
            } else {
                remarkInput.placeholder = 'Type here...';
                noteSubmitBtn.textContent = 'Add';
            }
        });
    });

    if (noteSubmitBtn && remarkInput) {
        const submitNote = async () => {
            const text = remarkInput.value.trim();
            if (!text) { App.showToast('Type something first'); return; }
            const operator = getMyOperator() || ((shift.operators || []).filter(o => !o.clock_out)[0] || {}).operator || '';
            noteSubmitBtn.disabled = true;
            try {
                if (noteType === 'comm') {
                    await API.createCommLog({ message: text, posted_by: operator || 'Unknown', shift_id: shift.id });
                    App.showToast('Posted to Comm Log');
                } else if (noteType === 'downtime') {
                    await API.addShiftRemark(shift.id, { remark: '\u26a0\ufe0f DOWNTIME: ' + text, operator, date: shift.date });
                    App.showToast('Downtime noted');
                } else {
                    await API.addShiftRemark(shift.id, { remark: text, operator, date: shift.date });
                }
                remarkInput.value = '';
                loadRemarks();
            } catch (e) { App.showToast('Error: ' + e.message); }
            noteSubmitBtn.disabled = false;
        };
        noteSubmitBtn.addEventListener('click', submitNote);
        remarkInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitNote(); });
    }

    // Maintenance buttons
    const maintHeaterBtn = document.getElementById('maint-heater-btn');
    const maintOtherBtn = document.getElementById('maint-other-btn');
    if (maintHeaterBtn) maintHeaterBtn.addEventListener('click', () => _showMaintenanceModal(shift, 'heater'));
    if (maintOtherBtn) maintOtherBtn.addEventListener('click', () => _showMaintenanceModal(shift, 'other'));

    // Comm log unread notification
    const commBadge = document.getElementById('comm-log-badge');
    if (commBadge && shift) {
        const currentOp = getMyOperator() || ((shift.operators || []).filter(o => !o.clock_out)[0] || {}).operator || '';
        if (currentOp) {
            try {
                const { unread } = await API.commLogUnreadCount(currentOp);
                if (unread > 0) {
                    commBadge.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" style="vertical-align:-3px"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z" fill="currentColor"/></svg> ' + unread + ' new message' + (unread > 1 ? 's' : '') + ' in Comm Log';
                    commBadge.classList.remove('hidden');
                    commBadge.addEventListener('click', () => Router.navigate('/comm-log'));
                }
            } catch {}
        }
    }

    // Load slab entries for this shift into home card
    const homeSlabList = document.getElementById('home-slab-list');
    if (homeSlabList && shift) {
        try {
            const [repairs, unreps] = await Promise.all([
                API.listRepairs({ shift_id: shift.id }),
                API.listUnrepairable({ shift_id: shift.id }),
            ]);
            repairs.forEach(r => r._type = 'repair');
            unreps.forEach(r => r._type = 'unrepairable');
            const all = [...repairs, ...unreps].sort((a, b) =>
                (a.created_at || '').localeCompare(b.created_at || '')
            );
            if (all.length === 0) {
                homeSlabList.innerHTML = '<p class="text-muted" style="font-size:12px;margin:0">No slabs logged yet.</p>';
            } else {
                homeSlabList.innerHTML = all.map((r, i) => {
                    const isUnrep = r._type === 'unrepairable';
                    const grade = isUnrep ? 'Unrepairable' : r.grade;
                    const gradeBadge = grade ? `<span class="log-row-grade grade-${_gradeClass(grade)}">${grade}</span>` : '';
                    const op = isUnrep ? (r.assessed_by || '-') : (r.operator || '-');
                    const initials = op.includes('(') ? op.split('(')[1].split(')')[0] : op.split(' ')[0];
                    return `<div class="log-row home-slab-row" data-id="${r.id}" data-type="${isUnrep ? 'unrepairable' : 'repair'}" style="font-size:13px">
                        <span class="log-row-num" style="min-width:20px;color:var(--text-muted)">${i + 1}</span>
                        <span class="log-row-colour">${r.colour || '-'}</span>
                        <span class="log-row-lot">${r.lot_number || '-'}</span>
                        <span class="log-row-slab">${r.slab_number || '-'}</span>
                        <span class="log-row-op">${initials}</span>
                        ${gradeBadge}
                    </div>`;
                }).join('');
                homeSlabList.querySelectorAll('.home-slab-row').forEach(el => {
                    el.addEventListener('click', () => {
                        if (el.dataset.type === 'unrepairable') showUnrepairableDetail(el.dataset.id);
                        else showRepairDetail(el.dataset.id);
                    });
                });
            }
        } catch {}
    }
});

function _estimateSlabSplit(shift) {
    const allOps = shift.operators || [];
    const count = allOps.length || 1;
    const each = +(shift.total_slabs / count).toFixed(1);
    return allOps.map(o => ({ id: o.id, operator: o.operator, slabs: each }));
}

function _runningHours(clockIn) {
    if (!clockIn) return 0;
    try {
        const p = clockIn.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
        if (!p) return 0;
        const dt = new Date(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]);
        return Math.max(0, ((Date.now() - dt.getTime()) / 3600000)).toFixed(1);
    } catch { return 0; }
}

function renderLoggedIn(shift, stats) {
    const activeOps = (shift.operators || []).filter(o => !o.clock_out);

    // Format date nicely
    const shiftDate = shift.date;
    let dateDisplay = shiftDate;
    let startTime = '';
    try {
        const d = new Date(shiftDate + 'T00:00:00');
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        dateDisplay = `${days[d.getDay()]}, ${months[d.getMonth()]} ${d.getDate()}`;
    } catch {}
    if (shift.started_at) {
        try {
            const p = shift.started_at.match(/(\d{2}):(\d{2})/);
            if (p) {
                const h = parseInt(p[1]);
                const ampm = h >= 12 ? 'PM' : 'AM';
                startTime = `${h % 12 || 12}:${p[2]} ${ampm}`;
            }
        } catch {}
    }

    // Names
    const names = activeOps.map(o => `<strong>${o.operator.split('(')[0].trim().split(' ')[0]}</strong>`).join(' &amp; ');

    // Slab split + hours per tech
    const split = _estimateSlabSplit(shift);
    const activeIds = new Set(activeOps.map(o => o.id));
    const activeSplit = split.filter(s => activeIds.has(s.id));

    const techRows = activeOps.map(o => {
        const firstName = o.operator.split('(')[0].trim().split(' ')[0];
        const slabInfo = activeSplit.find(s => s.id === o.id);
        const slabs = slabInfo ? slabInfo.slabs : 0;
        const hrs = o.hours_override || _runningHours(o.clock_in);
        return `<div class="flex justify-between" style="padding:4px 0;font-size:13px">
            <span><strong>${firstName}</strong></span>
            <span>${slabs} slabs &middot; ${hrs} hrs</span>
        </div>`;
    }).join('');

    // Checklist status
    const shiftTasks = JSON.parse(localStorage.getItem('shiftTasks_' + (shift && shift.id || '')) || '{}');
    const dutyDone = shiftTasks.dutyChecklist || false;
    const craneDone = shiftTasks.craneInspection || false;

    const unrep = stats.today_unrepairable || 0;

    return `
        <div style="margin-bottom:12px">
            <a href="#/slab/new" class="btn btn-primary btn-lg btn-block" style="padding:18px;font-size:18px;display:flex;align-items:center;justify-content:center;gap:8px">
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z" fill="currentColor"/></svg>
                Add Slab
            </a>
        </div>
        <div class="card">
            <div class="flex justify-between items-center">
                <div>
                    <div style="font-size:12px;color:var(--text-muted)">${dateDisplay}${startTime ? ' &middot; ' + startTime : ''}</div>
                </div>
                <div class="flex gap-8" style="align-items:center">
                    <button class="btn btn-sm btn-outline" id="add-tech-btn">+ Tech</button>
                    <button class="btn btn-sm btn-danger" id="logout-btn" style="display:flex;align-items:center;gap:4px"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z" fill="currentColor"/></svg>Log Out</button>
                </div>
            </div>
            <div style="display:flex;gap:12px;margin-top:12px;padding:10px 0;border-top:1px solid var(--border)">
                <div style="text-align:center;flex:1">
                    <div style="font-size:28px;font-weight:700">${shift.total_slabs}</div>
                    <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:1px">Repaired</div>
                </div>
                <div style="text-align:center;flex:1">
                    <div style="font-size:28px;font-weight:700;color:var(--danger)">${unrep}</div>
                    <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:1px">Unrepairable</div>
                </div>
            </div>
            <!-- tech split data kept but hidden: ${activeOps.length} ops -->
            <div id="home-slab-list" style="border-top:1px solid var(--border);margin-top:8px;padding-top:8px"></div>
        </div>
        <div class="flex gap-8 mb-12">
            <a href="#/task/duties" class="card" style="flex:1;padding:14px;text-decoration:none;display:flex;align-items:center;gap:10px;margin:0;color:var(--text)">
                <span style="font-size:22px;width:28px;text-align:center">${dutyDone ? '<span style="color:var(--success)">&#9745;</span>' : '<span style="color:var(--text-muted)">&#9744;</span>'}</span>
                <span style="font-size:14px;font-weight:600">Duty Checklist</span>
            </a>
            <a href="#/task/crane" class="card" style="flex:1;padding:14px;text-decoration:none;display:flex;align-items:center;gap:10px;margin:0;color:var(--text)">
                <span style="font-size:22px;width:28px;text-align:center">${craneDone ? '<span style="color:var(--success)">&#9745;</span>' : '<span style="color:var(--text-muted)">&#9744;</span>'}</span>
                <span style="font-size:14px;font-weight:600">Crane Inspection</span>
            </a>
        </div>
        <span id="comm-log-badge" class="hidden" style="background:var(--danger);color:#fff;border-radius:8px;padding:4px 12px;font-size:13px;font-weight:700;display:block;text-align:center;margin-bottom:12px;cursor:pointer"></span>
        <div class="card">
            <h3 class="card-title" style="margin-bottom:8px">Notes &amp; Actions</h3>
            <div id="shift-remarks-list" style="margin-bottom:8px"></div>
            <div class="flex gap-8 mb-8">
                <input type="text" class="form-input" id="shift-remark-input" placeholder="Extra tasks done / shift remarks..." style="flex:1">
                <button class="btn btn-primary" id="note-submit-btn" style="flex-shrink:0;padding:8px 16px">Add</button>
            </div>
            <div class="flex gap-8 mb-8">
                <button class="btn btn-outline btn-sm btn-block note-type-btn active" data-type="remark" id="type-remark-btn" style="display:flex;align-items:center;justify-content:center;gap:4px"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" fill="currentColor"/></svg>Remark</button>
                <button class="btn btn-outline btn-sm btn-block note-type-btn" data-type="comm" id="type-comm-btn" style="display:flex;align-items:center;justify-content:center;gap:4px"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z" fill="currentColor"/></svg>Comm</button>
                <button class="btn btn-outline btn-sm btn-block note-type-btn" data-type="downtime" id="type-downtime-btn" style="display:flex;align-items:center;justify-content:center;gap:4px"><svg viewBox="0 0 24 24" width="14" height="14"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z" fill="currentColor"/></svg>Downtime</button>
            </div>
        </div>
        <div class="card" style="margin-top:12px">
            <h3 class="card-title" style="margin-bottom:8px;display:flex;align-items:center;gap:6px">
                <svg viewBox="0 0 24 24" width="18" height="18"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z" fill="currentColor"/></svg>
                Maintenance
            </h3>
            <div class="flex gap-8">
                <button class="btn btn-outline btn-block" id="maint-heater-btn" style="display:flex;align-items:center;justify-content:center;gap:6px;padding:14px">
                    <svg viewBox="0 0 24 24" width="16" height="16"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z" fill="var(--danger)"/></svg>
                    Heater Issue
                </button>
                <button class="btn btn-outline btn-block" id="maint-other-btn" style="display:flex;align-items:center;justify-content:center;gap:6px;padding:14px">
                    <svg viewBox="0 0 24 24" width="16" height="16"><path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" fill="var(--warning)"/></svg>
                    Non-Heater Issue
                </button>
            </div>
        </div>
    `;
}

async function showLoginModal() {
    let roster = [];
    try { roster = await API.getOperators(); } catch {}

    const opCards = roster.map(op =>
        `<div class="op-select-card" data-value="${op.name} (${op.short_code})">
            <div class="op-select-name">${op.name}</div>
            <div class="op-select-code">${op.short_code}</div>
        </div>`
    ).join('');

    const { close, el } = App.showModal('Log In', `
        <label class="form-label">Who are you?</label>
        <div class="op-select-grid" id="operators-list">
            ${opCards || '<p class="text-muted">No operators configured. Add them in Dashboard settings.</p>'}
        </div>
        <button class="btn btn-primary btn-block btn-lg mt-12" id="confirm-login">Log In</button>
    `);

    // Single-select: tap one card, deselect others
    el.querySelectorAll('.op-select-card').forEach(card => {
        card.addEventListener('click', () => {
            el.querySelectorAll('.op-select-card').forEach(c => c.classList.remove('selected'));
            card.classList.add('selected');
        });
    });

    el.querySelector('#confirm-login').addEventListener('click', async () => {
        const selected = el.querySelector('.op-select-card.selected');
        if (!selected) {
            App.showToast('Tap your name to log in');
            return;
        }

        try {
            // Check for existing active shift first — resume it instead of creating duplicate
            const existing = await API.getActiveShift();
            if (existing && existing.is_active) {
                // Check if this operator is already in the shift
                const alreadyIn = (existing.operators || []).some(o => o.operator === selected.dataset.value && !o.clock_out);
                if (!alreadyIn) {
                    await API.addOperator(existing.id, selected.dataset.value);
                }
                setMyOperator(selected.dataset.value);
                const updated = await API.getActiveShift();
                AppState.set('activeShift', updated);
                App._updateShiftBadge(updated);
                App.applyTheme();
                close();
                Router._resolve();
                App.showToast('Logged in');
                return;
            }

            setMyOperator(selected.dataset.value);
            const shift = await API.createShift({ date: todayStr(), operators: [selected.dataset.value] });
            AppState.set('activeShift', shift);
            App._updateShiftBadge(shift);
            App.applyTheme();
            close();
            Router._resolve();
            App.showToast('Logged in');
        } catch (e) {
            App.showToast('Error: ' + e.message);
        }
    });
}

async function showAddTechModal(shift) {
    let roster = [];
    try { roster = await API.getOperators(); } catch {}

    // Filter out operators already in this shift
    const existing = (shift.operators || []).map(o => o.operator);
    const available = roster.filter(op => !existing.includes(`${op.name} (${op.short_code})`));

    if (available.length === 0) {
        App.showToast('All operators are already logged in');
        return;
    }

    const opCards = available.map(op =>
        `<div class="op-select-card" data-value="${op.name} (${op.short_code})">
            <div class="op-select-name">${op.name}</div>
            <div class="op-select-code">${op.short_code}</div>
        </div>`
    ).join('');

    const { close, el } = App.showModal('Add Tech', `
        <div class="op-select-grid">${opCards}</div>
        <button class="btn btn-primary btn-block btn-lg mt-12" id="confirm-add-tech">Add</button>
    `);

    el.querySelectorAll('.op-select-card').forEach(card => {
        card.addEventListener('click', () => {
            el.querySelectorAll('.op-select-card').forEach(c => c.classList.remove('selected'));
            card.classList.add('selected');
        });
    });

    el.querySelector('#confirm-add-tech').addEventListener('click', async () => {
        const selected = el.querySelector('.op-select-card.selected');
        if (!selected) { App.showToast('Select a tech'); return; }
        try {
            const updated = await API.addOperator(shift.id, selected.dataset.value);
            AppState.set('activeShift', updated);
            App._updateShiftBadge(updated);
            close();
            Router._resolve();
            App.showToast('Tech added');
        } catch (e) {
            App.showToast('Error: ' + e.message);
        }
    });
}

// Old showShiftSummary removed — replaced by the version above with hours/tasks


// =============================================
// SCREEN: ADD SLAB (combined Repair + Unrepairable)
// =============================================
Router.register('/slab/new', async (root) => {
    await App.refreshShift();
    const shift = AppState.get('activeShift');
    if (!shift || !shift.is_active) {
        root.innerHTML = `
            <div class="card text-center">
                <h2 class="card-title">Not Logged In</h2>
                <p class="text-muted mb-12">You need to log in before adding slabs.</p>
                <a href="#/" class="btn btn-primary btn-block">Go to Login</a>
            </div>
        `;
        return;
    }

    const shiftOps = (shift.operators || []).filter(o => !o.clock_out).map(o => o.operator);
    const autoOperator = getMyOperator() || (shiftOps.length > 0 ? shiftOps[0] : '');

    // Scan page — big scan button, no type toggle (outcome chosen at end)
    root.innerHTML = `
        <h2 class="mb-12">Add Slab</h2>

        <div class="mb-12">
            <button class="btn btn-success btn-block btn-lg" id="scan-label-btn" style="padding:20px;font-size:18px;">
                <svg viewBox="0 0 24 24" width="24" height="24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM6 20V4h7v5h5v11H6zm2-8h8v2H8v-2zm0 4h5v2H8v-2z" fill="currentColor"/></svg>
                Scan Label
            </button>
            <div class="scan-progress" id="scan-progress">
                <div class="scan-progress-track">
                    <div class="scan-progress-fill" id="scan-progress-fill"></div>
                </div>
                <div class="scan-progress-label" id="scan-progress-label"></div>
            </div>
        </div>

        <p class="text-muted text-center" style="margin-top:24px">or</p>
        <button class="btn btn-outline btn-block btn-lg mt-8" id="manual-entry-btn" style="padding:16px;font-size:16px;">Enter Manually</button>
    `;

    // Manual entry — go to wizard step 1 with empty data
    document.getElementById('manual-entry-btn').addEventListener('click', () => {
        AppState.set('wizardData', {
            repair_date: todayStr(),
            operator: autoOperator,
            shift_id: shift.id,
        });
        Router.navigate('/slab/step1');
    });

    // Compress image helper
    function compressImage(file, maxDim = 1200, quality = 0.75) {
        return new Promise((resolve, reject) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                let w = img.width, h = img.height;
                const scale = Math.min(1, maxDim / Math.max(w, h));
                w = Math.round(w * scale);
                h = Math.round(h * scale);
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                canvas.toBlob(blob => {
                    URL.revokeObjectURL(url);
                    canvas.width = 1; canvas.height = 1;
                    if (!blob) { resolve(file); return; } // fallback to original
                    resolve(blob);
                }, 'image/jpeg', quality);
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(file); // fallback to original
            };
            img.src = url;
        });
    }

    // Scan label
    const labelBtn = document.getElementById('scan-label-btn');
    const progressWrap = document.getElementById('scan-progress');
    const progressFill = document.getElementById('scan-progress-fill');
    const progressLabel = document.getElementById('scan-progress-label');

    labelBtn.addEventListener('click', () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.capture = 'environment';

        input.onchange = async (e) => {
            const file = e.target.files[0];
            if (!file) return;

            labelBtn.textContent = 'Scanning...';
            labelBtn.disabled = true;
            if (progressWrap) {
                progressFill.style.width = '30%';
                progressLabel.textContent = 'Uploading...';
                progressWrap.classList.add('active');
            }

            try {
                const blob = await compressImage(file);
                if (progressFill) progressFill.style.width = '60%';
                if (progressLabel) progressLabel.textContent = 'Decoding...';

                const imageFile = new File([blob], 'label.jpg', { type: 'image/jpeg' });
                const f = await API.scanLabel(imageFile);

                if (progressFill) progressFill.style.width = '100%';
                if (progressLabel) progressLabel.textContent = 'Done';

                if (f.error) {
                    App.showToast('Scan error: ' + f.error);
                    return;
                }

                AppState.set('wizardData', {
                    repair_date: todayStr(),
                    operator: autoOperator,
                    shift_id: shift.id,
                    colour: f.colour || '',
                    lot_number: f.lot_number || '',
                    slab_number: f.slab_number || '',
                    line: f.line || '',
                    barcode_raw: f.barcode_raw || '',
                    thickness_mm: f.thickness_mm || '',
                    defect_type_1: f.defect_type_1 || '',
                    date_sent_to_repair: f.date_sent_to_repair || '',
                });

                Router.navigate('/slab/step1');
            } catch (err) {
                App.showToast('Scan error: ' + err.message);
            } finally {
                labelBtn.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM6 20V4h7v5h5v11H6zm2-8h8v2H8v-2zm0 4h5v2H8v-2z" fill="currentColor"/></svg> Scan Label';
                labelBtn.disabled = false;
                if (progressWrap) setTimeout(() => progressWrap.classList.remove('active'), 600);
            }
        };

        input.click();
    });
});

// ---- Wizard Step 1: Colour + Lot# ----
Router.register('/slab/step1', async (root) => {
    const data = AppState.get('wizardData');
    if (!data) { Router.navigate('/slab/new'); return; }

    // Load all colours and lots for the scanned colour
    let colours = [];
    let lots = [];
    try { colours = await API.getColours(''); } catch {}
    if (data.colour) {
        try { lots = await API.getRepairLots(data.colour); } catch {}
    }

    const colourOptions = colours.map(c =>
        `<option value="${c}" ${c === data.colour ? 'selected' : ''}>${c}</option>`
    ).join('');

    root.innerHTML = `
        <div class="wizard-step">
            <div class="wizard-step-title">Step 1 of 4</div>

            <div class="wizard-field">
                <label>Colour</label>
                <select class="wizard-select ${data.colour ? 'filled' : ''}" id="wiz-colour">
                    <option value="">-- Select Colour --</option>
                    ${colourOptions}
                </select>
            </div>

            <div class="wizard-field" style="position:relative">
                <label>Lot #</label>
                <input type="text" class="wizard-input ${data.lot_number ? 'filled' : ''}" id="wiz-lot-input"
                    placeholder="Tap to enter lot #" readonly value="${data.lot_number || ''}" autocomplete="off">
                <div id="wiz-lot-chips" class="wizard-lot-grid" style="margin-top:8px;display:none"></div>
            </div>

            <div class="wizard-field">
                <label>Slab #</label>
                <input type="text" class="wizard-input ${data.slab_number ? 'filled' : ''}" id="wiz-slab-input"
                    placeholder="Tap to enter slab #" readonly value="${data.slab_number || ''}">
            </div>

            <div class="wizard-btn-row">
                <button class="btn btn-danger wizard-next-btn" id="wiz-step1-unrep" disabled>Unrepairable</button>
                <button class="btn btn-primary wizard-next-btn" id="wiz-step1-next" disabled>Next</button>
            </div>
        </div>
    `;

    const colourSel = document.getElementById('wiz-colour');
    const lotInput = document.getElementById('wiz-lot-input');
    const lotChips = document.getElementById('wiz-lot-chips');
    const slabInput = document.getElementById('wiz-slab-input');
    const nextBtn = document.getElementById('wiz-step1-next');
    const unrepBtn = document.getElementById('wiz-step1-unrep');

    function checkNext() {
        const hasColour = colourSel.value !== '';
        const hasLot = lotInput.value.trim() !== '';
        const hasSlab = slabInput.value.trim() !== '';
        const allFilled = hasColour && hasLot && hasSlab;
        nextBtn.disabled = !allFilled;
        unrepBtn.disabled = !allFilled;
        colourSel.classList.toggle('filled', hasColour);
        lotInput.classList.toggle('filled', hasLot);
        slabInput.classList.toggle('filled', hasSlab);
    }

    function renderLotChips(lotList, selectedLot) {
        if (lotList.length === 0) {
            lotChips.innerHTML = '';
            return;
        }
        // Show up to 6 most recent lots
        lotChips.innerHTML = lotList.slice(0, 6).map(lot =>
            `<div class="wizard-lot-chip ${lot === selectedLot ? 'selected' : ''}" data-lot="${lot}">${lot}</div>`
        ).join('');

        lotChips.querySelectorAll('.wizard-lot-chip').forEach(chip => {
            chip.addEventListener('click', () => {
                lotChips.querySelectorAll('.wizard-lot-chip').forEach(c => c.classList.remove('selected'));
                chip.classList.add('selected');
                lotInput.value = chip.dataset.lot;
                checkNext();
            });
        });
    }

    renderLotChips(lots, data.lot_number || '');

    // Custom numpad — inserted inline right after the active field
    let numpadTarget = null;
    let numpadEl = null;
    const numpadHTML = `<div class="wizard-numpad"><div class="numpad-grid">
        ${[1,2,3,4,5,6,7,8,9].map(n => `<button class="numpad-key" data-key="${n}">${n}</button>`).join('')}
        <button class="numpad-key numpad-clear" data-key="backspace"><svg viewBox="0 0 24 24" width="20" height="20"><path d="M22 3H7c-.69 0-1.23.35-1.59.88L0 12l5.41 8.11c.36.53.9.89 1.59.89h15c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H7.07L2.4 12l4.66-7H22v14zm-11.59-2L14 13.41 17.59 17 19 15.59 15.41 12 19 8.41 17.59 7 14 10.59 10.41 7 9 8.41 12.59 12 9 15.59z" fill="currentColor"/></svg></button>
        <button class="numpad-key" data-key="0">0</button>
        <button class="numpad-key numpad-done" data-key="done">&#10003;</button>
    </div></div>`;

    function showNumpad(input) {
        if (numpadTarget === input) return;
        hideNumpad();
        numpadTarget = input;
        input.classList.add('numpad-active');

        // Show lot chips when editing lot
        if (input === lotInput && lotChips.children.length > 0) lotChips.style.display = '';
        if (input === slabInput) lotChips.style.display = 'none';

        // Insert numpad right after the field's parent
        const fieldDiv = input.closest('.wizard-field');
        numpadEl = document.createElement('div');
        numpadEl.innerHTML = numpadHTML;
        numpadEl = numpadEl.firstElementChild;
        fieldDiv.after(numpadEl);

        numpadEl.addEventListener('click', (e) => {
            e.stopPropagation();
            const btn = e.target.closest('.numpad-key');
            if (!btn) return;
            const key = btn.dataset.key;
            if (key === 'done') {
                hideNumpad();
            } else if (key === 'backspace') {
                numpadTarget.value = numpadTarget.value.slice(0, -1);
            } else {
                numpadTarget.value += key;
            }
            if (numpadTarget) {
                numpadTarget.classList.toggle('filled', numpadTarget.value.trim() !== '');
                // Update lot chips selection
                if (numpadTarget === lotInput) {
                    lotChips.querySelectorAll('.wizard-lot-chip').forEach(c => {
                        c.classList.toggle('selected', c.dataset.lot === lotInput.value.trim());
                    });
                    // Auto-close after 4 digits for lot#
                    if (lotInput.value.length >= 4) {
                        hideNumpad();
                    }
                }
                checkNext();
            }
        });

        // Scroll field into view
        input.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function hideNumpad() {
        if (numpadEl) { numpadEl.remove(); numpadEl = null; }
        if (numpadTarget) numpadTarget.classList.remove('numpad-active');
        lotChips.style.display = 'none';
        numpadTarget = null;
    }

    lotInput.addEventListener('click', (e) => {
        e.stopPropagation();
        showNumpad(lotInput);
    });
    slabInput.addEventListener('click', (e) => {
        e.stopPropagation();
        showNumpad(slabInput);
    });

    // Close numpad on outside tap
    document.addEventListener('click', (e) => {
        if (numpadTarget && numpadEl && !numpadEl.contains(e.target)
            && e.target !== lotInput && e.target !== slabInput
            && !lotChips.contains(e.target)) {
            hideNumpad();
        }
    });

    // When colour changes, reload lot chips (but preserve scan-filled lot#)
    colourSel.addEventListener('change', async () => {
        const colour = colourSel.value;
        data.colour = colour;
        const existingLot = lotInput.value.trim();
        lotChips.innerHTML = '';

        if (colour) {
            try {
                const newLots = await API.getRepairLots(colour);
                // Keep the existing lot if it was from a scan, otherwise clear
                if (!existingLot || !data.barcode_raw) {
                    lotInput.value = '';
                }
                renderLotChips(newLots, lotInput.value.trim());
                // Auto-fill first lot if only one and lot is empty
                if (!lotInput.value.trim() && newLots.length === 1) {
                    lotInput.value = newLots[0];
                }
            } catch {}
        } else {
            lotInput.value = '';
        }
        checkNext();
    });


    nextBtn.addEventListener('click', () => {
        data.colour = colourSel.value;
        data.lot_number = lotInput.value.trim();
        data.slab_number = slabInput.value.trim();
        AppState.set('wizardData', data);
        Router.navigate('/slab/step2');
    });

    unrepBtn.addEventListener('click', () => {
        data.colour = colourSel.value;
        data.lot_number = lotInput.value.trim();
        data.slab_number = slabInput.value.trim();
        AppState.set('wizardData', data);
        _showUnrepairableModal(data);
    });

    // Initial check — enables buttons if fields are pre-filled from scan
    checkNext();
});

// ---- Wizard Step 2: Thickness (buttons) ----
Router.register('/slab/step2', async (root) => {
    const data = AppState.get('wizardData');
    if (!data) { Router.navigate('/slab/new'); return; }

    // Pre-select from existing data
    let selBase = null;
    let selDecimal = null;
    if (data.thickness_mm) {
        const t = parseFloat(data.thickness_mm);
        selBase = Math.floor(t);
        selDecimal = Math.round((t - selBase) * 10) / 10;
    }

    root.innerHTML = `
        <div class="wizard-step">
            <div class="wizard-step-title">Step 2 of 4 — ${data.colour} / ${data.lot_number}-${data.slab_number}</div>

            <div class="wizard-field">
                <label>Thickness (mm)</label>
                <div class="wizard-thickness-display" id="wiz-thick-display" style="cursor:pointer" title="Tap to type">${selBase != null && selDecimal != null ? (selBase + selDecimal).toFixed(1) : '—'}</div>
                <input type="number" step="0.1" class="wizard-input" id="wiz-thick-manual"
                    placeholder="Type thickness" style="display:none" value="${data.thickness_mm || ''}">
            </div>

            <div class="wizard-field">
                <div class="wizard-thick-grid" id="wiz-base-btns">
                    ${[30, 29, 20, 19].map(v =>
                        `<button class="wizard-thick-btn ${selBase === v ? 'selected' : ''}" data-val="${v}">${v}</button>`
                    ).join('')}
                </div>
            </div>

            <div class="wizard-field">
                <div class="wizard-thick-grid wizard-thick-decimal" id="wiz-decimal-btns" style="${selBase != null ? '' : 'opacity:0.3;pointer-events:none'}">
                    ${[0, .1, .2, .3, .4, .5, .6, .7, .8, .9].map(v =>
                        `<button class="wizard-thick-btn small ${selDecimal === v ? 'selected' : ''}" data-val="${v}">.${(v * 10).toFixed(0)}</button>`
                    ).join('')}
                </div>
            </div>

            <div class="wizard-btn-row">
                <button class="btn btn-outline wizard-next-btn" id="wiz-step2-back">Back</button>
                <button class="btn btn-primary wizard-next-btn" id="wiz-step2-next" ${selBase == null || selDecimal == null ? 'disabled' : ''}>Next</button>
            </div>
        </div>
    `;

    const display = document.getElementById('wiz-thick-display');
    const manualInput = document.getElementById('wiz-thick-manual');
    const baseBtns = document.getElementById('wiz-base-btns');
    const decimalBtns = document.getElementById('wiz-decimal-btns');
    const nextBtn = document.getElementById('wiz-step2-next');
    let manualMode = false;

    // Tap display to switch to manual typing
    display.addEventListener('click', () => {
        manualMode = true;
        display.style.display = 'none';
        baseBtns.parentElement.style.display = 'none';
        decimalBtns.parentElement.style.display = 'none';
        manualInput.style.display = '';
        manualInput.focus();
    });

    manualInput.addEventListener('input', () => {
        const val = manualInput.value.trim();
        if (val && !isNaN(parseFloat(val))) {
            nextBtn.disabled = false;
            manualInput.classList.add('filled');
        } else {
            nextBtn.disabled = true;
            manualInput.classList.remove('filled');
        }
    });

    function updateDisplay() {
        if (selBase != null && selDecimal != null) {
            display.textContent = (selBase + selDecimal).toFixed(1);
            display.classList.add('filled');
            nextBtn.disabled = false;
        } else if (selBase != null) {
            display.textContent = selBase + '.?';
            display.classList.remove('filled');
            nextBtn.disabled = true;
        } else {
            display.textContent = '—';
            display.classList.remove('filled');
            nextBtn.disabled = true;
        }
    }

    baseBtns.addEventListener('click', (e) => {
        const btn = e.target.closest('.wizard-thick-btn');
        if (!btn) return;
        selBase = parseInt(btn.dataset.val);
        baseBtns.querySelectorAll('.wizard-thick-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        decimalBtns.style.opacity = '';
        decimalBtns.style.pointerEvents = '';
        updateDisplay();
    });

    decimalBtns.addEventListener('click', (e) => {
        const btn = e.target.closest('.wizard-thick-btn');
        if (!btn) return;
        selDecimal = parseFloat(btn.dataset.val);
        decimalBtns.querySelectorAll('.wizard-thick-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        updateDisplay();
    });

    function getThickness() {
        if (manualMode) return manualInput.value.trim() || null;
        if (selBase != null && selDecimal != null) return (selBase + selDecimal).toFixed(1);
        return null;
    }

    document.getElementById('wiz-step2-back').addEventListener('click', () => {
        data.thickness_mm = getThickness();
        AppState.set('wizardData', data);
        Router.navigate('/slab/step1');
    });

    nextBtn.addEventListener('click', () => {
        data.thickness_mm = getThickness();
        AppState.set('wizardData', data);
        Router.navigate('/slab/step3');
    });
});

// ---- Wizard Step 3: Defects + Remarks ----
Router.register('/slab/step3', async (root) => {
    const data = AppState.get('wizardData');
    if (!data) { Router.navigate('/slab/new'); return; }

    // Build initial selected defects from data
    const initialSelected = [data.defect_type_1, data.defect_type_2, data.defect_type_3].filter(Boolean);
    const otherDefects = DEFECT_CODES.filter(d => !TOP_DEFECTS.includes(d.code));

    function chipHtml(code, selected) {
        const selIdx = initialSelected.indexOf(code);
        const colourStyle = selected && selIdx >= 0 ? `background:${DEFECT_SLOT_COLOURS[selIdx]};border-color:${DEFECT_SLOT_COLOURS[selIdx]};color:#fff;` : '';
        return `<button class="defect-chip ${selected ? 'selected' : ''}" data-code="${code}" type="button" ${colourStyle ? `style="${colourStyle}"` : ''}>${code}</button>`;
    }

    root.innerHTML = `
        <div class="wizard-step">
            <div class="wizard-step-title">Step 3 of 4 — ${data.colour} / ${data.lot_number}-${data.slab_number}</div>

            <div class="wizard-field">
                <label># Defects repaired</label>
                <div id="defect-count-btns" style="display:flex;gap:8px">
                    ${[1,2,3,4].map(n => `<button class="wizard-thick-btn ${data.num_defects == n ? 'selected' : ''}" data-val="${n}" type="button" style="flex:1">${n}</button>`).join('')}
                    <button class="wizard-thick-btn ${data.num_defects >= 5 ? 'selected' : ''}" data-val="5+" type="button" style="flex:1">5+</button>
                </div>
                <input type="number" class="wizard-input hidden" id="wiz-defects-manual" min="5" placeholder="Enter number..." inputmode="numeric" value="${data.num_defects >= 5 ? data.num_defects : ''}" style="margin-top:8px">
                <input type="hidden" id="wiz-defects" value="${data.num_defects ?? ''}">
            </div>
            <div class="wizard-field">
                <label># Missed defects</label>
                <div id="missed-count-btns" style="display:flex;gap:8px">
                    ${[0,1,2,3].map(n => `<button class="wizard-thick-btn ${(data.num_missed_defects ?? 0) == n ? 'selected' : ''}" data-val="${n}" type="button" style="flex:1">${n}</button>`).join('')}
                    <button class="wizard-thick-btn ${data.num_missed_defects >= 4 ? 'selected' : ''}" data-val="4+" type="button" style="flex:1">4+</button>
                </div>
                <input type="number" class="wizard-input hidden" id="wiz-missed-manual" min="4" placeholder="Enter number..." inputmode="numeric" value="${data.num_missed_defects >= 4 ? data.num_missed_defects : ''}" style="margin-top:8px">
                <input type="hidden" id="wiz-missed" value="${data.num_missed_defects ?? 0}">
            </div>

            <div class="wizard-field">
                <label>Defect Types <span style="font-weight:400;font-size:12px;color:var(--text-muted)">(tap to select, max 3 — <span style="color:#e74c3c">\u25CF</span> <span style="color:#3498db">\u25CF</span> <span style="color:#27ae60">\u25CF</span> match diagram)</span></label>
                <div id="defect-chips" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:8px">
                    ${TOP_DEFECTS.map(code => chipHtml(code, initialSelected.includes(code))).join('')}
                </div>
                <button type="button" class="btn btn-sm btn-outline" id="more-defects-btn" style="font-size:13px;padding:6px 12px">+ More defects</button>
                <div id="more-defects-list" class="hidden" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
                    ${otherDefects.map(d => chipHtml(d.code, initialSelected.includes(d.code))).join('')}
                </div>
                <div id="defect-selection-display" style="margin-top:6px;font-size:13px;color:var(--text-muted)"></div>
            </div>

            <div class="wizard-field" style="flex:1;display:flex;flex-direction:column">
                <label>Slab Remarks</label>
                <div style="display:flex;gap:8px;flex:1">
                    <textarea class="wizard-input" id="wiz-remarks" placeholder="Slab remarks..." style="font-size:16px;resize:none;flex:1">${data.remarks || ''}</textarea>
                    <div id="wiz-voice-mount" style="flex-shrink:0;align-self:flex-start;margin-top:4px"></div>
                </div>
                <div style="margin-top:8px">
                    <span style="font-size:12px;color:var(--text-muted)">Quick Tags</span>
                    <div id="slab-tags" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:4px">
                        ${['BIGGER', 'DIRTY', '50/50', 'R2B', 'VEIN PITTING', 'ICEBURG'].map(tag => {
                            const isOn = (data.remarks || '').toUpperCase().includes(tag);
                            return `<button class="defect-chip ${isOn ? 'selected' : ''}" data-tag="${tag}" type="button" style="font-size:12px;padding:6px 10px;min-width:auto;min-height:32px">${tag}</button>`;
                        }).join('')}
                    </div>
                </div>
            </div>

            <div class="wizard-btn-row">
                <button class="btn btn-outline wizard-next-btn" id="wiz-step3-back">Back</button>
                <button class="btn btn-primary wizard-next-btn" id="wiz-step3-next">Next</button>
            </div>
        </div>
    `;

    const defectsInput = document.getElementById('wiz-defects');
    const missedInput = document.getElementById('wiz-missed');
    const nextBtn = document.getElementById('wiz-step3-next');

    function checkNext() {
        nextBtn.disabled = defectsInput.value === '';
    }

    // Defect count buttons
    const defectsManual = document.getElementById('wiz-defects-manual');
    document.getElementById('defect-count-btns').addEventListener('click', (e) => {
        const btn = e.target.closest('.wizard-thick-btn');
        if (!btn) return;
        document.querySelectorAll('#defect-count-btns .wizard-thick-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        if (btn.dataset.val === '5+') {
            defectsManual.classList.remove('hidden');
            defectsManual.focus();
            defectsInput.value = defectsManual.value || '';
        } else {
            defectsManual.classList.add('hidden');
            defectsInput.value = btn.dataset.val;
        }
        checkNext();
    });
    defectsManual.addEventListener('input', () => {
        defectsInput.value = defectsManual.value;
        checkNext();
    });

    // Missed count buttons (0 pre-selected)
    const missedManual = document.getElementById('wiz-missed-manual');
    document.getElementById('missed-count-btns').addEventListener('click', (e) => {
        const btn = e.target.closest('.wizard-thick-btn');
        if (!btn) return;
        document.querySelectorAll('#missed-count-btns .wizard-thick-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        if (btn.dataset.val === '4+') {
            missedManual.classList.remove('hidden');
            missedManual.focus();
            missedInput.value = missedManual.value || '';
        } else {
            missedManual.classList.add('hidden');
            missedInput.value = btn.dataset.val;
        }
    });
    missedManual.addEventListener('input', () => {
        missedInput.value = missedManual.value;
    });

    // Defect chip selection
    const selectedDefects = [...initialSelected];
    const chipsContainer = document.getElementById('defect-chips');
    const moreList = document.getElementById('more-defects-list');
    const selDisplay = document.getElementById('defect-selection-display');

    function refreshChipColours() {
        // Re-colour all defect chips based on current selection order
        document.querySelectorAll('#defect-chips .defect-chip, #more-defects-list .defect-chip').forEach(chip => {
            const code = chip.dataset.code;
            const selIdx = selectedDefects.indexOf(code);
            if (selIdx >= 0) {
                chip.classList.add('selected');
                chip.style.background = DEFECT_SLOT_COLOURS[selIdx];
                chip.style.borderColor = DEFECT_SLOT_COLOURS[selIdx];
                chip.style.color = '#fff';
            } else {
                chip.classList.remove('selected');
                chip.style.background = '';
                chip.style.borderColor = '';
                chip.style.color = '';
            }
        });
        // Update display text with coloured dots
        selDisplay.innerHTML = selectedDefects.length > 0
            ? selectedDefects.map((code, i) => `<span style="color:${DEFECT_SLOT_COLOURS[i]}; font-weight:600">\u25CF ${code}</span>`).join('&nbsp;&nbsp;')
            : '';
    }
    refreshChipColours();

    function handleChipClick(e) {
        const chip = e.target.closest('.defect-chip');
        if (!chip) return;
        const code = chip.dataset.code;
        const idx = selectedDefects.indexOf(code);
        if (idx >= 0) {
            selectedDefects.splice(idx, 1);
        } else if (selectedDefects.length < 3) {
            selectedDefects.push(code);
        } else {
            App.showToast('Max 3 defect types');
            return;
        }
        refreshChipColours();
    }

    chipsContainer.addEventListener('click', handleChipClick);
    moreList.addEventListener('click', handleChipClick);

    document.getElementById('more-defects-btn').addEventListener('click', (e) => {
        moreList.classList.toggle('hidden');
        e.target.textContent = moreList.classList.contains('hidden') ? '+ More defects' : '- Hide';
    });

    // Close dropdowns when tapping outside
    document.addEventListener('click', () => {
        document.querySelectorAll('.custom-dropdown.open').forEach(d => d.classList.remove('open'));
    });

    checkNext();

    // Voice input for remarks
    const voiceMount = document.getElementById('wiz-voice-mount');
    const remarksTextarea = document.getElementById('wiz-remarks');
    if (typeof VoiceInput !== 'undefined') {
        voiceMount.appendChild(VoiceInput.createButton(remarksTextarea));
    }

    // Slab tags — toggle tag text in remarks
    document.getElementById('slab-tags').addEventListener('click', (e) => {
        const chip = e.target.closest('.defect-chip');
        if (!chip) return;
        const tag = chip.dataset.tag;
        const current = remarksTextarea.value.toUpperCase();
        if (current.includes(tag)) {
            // Remove tag from remarks
            remarksTextarea.value = remarksTextarea.value
                .replace(new RegExp('\\s*' + tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*', 'gi'), ' ')
                .replace(/\s+/g, ' ').trim();
            chip.classList.remove('selected');
        } else {
            // Add tag to remarks
            const sep = remarksTextarea.value.trim() ? ' ' : '';
            remarksTextarea.value = remarksTextarea.value.trim() + sep + tag;
            chip.classList.add('selected');
        }
    });

    function collectData() {
        data.num_defects = parseInt(defectsInput.value) || 0;
        data.num_missed_defects = parseInt(missedInput.value) || 0;
        data.defect_type_1 = selectedDefects[0] || '';
        data.defect_type_2 = selectedDefects[1] || '';
        data.defect_type_3 = selectedDefects[2] || '';
        data.remarks = remarksTextarea.value.trim();
    }

    document.getElementById('wiz-step3-back').addEventListener('click', () => {
        collectData();
        AppState.set('wizardData', data);
        Router.navigate('/slab/step2');
    });

    nextBtn.addEventListener('click', () => {
        collectData();
        AppState.set('wizardData', data);
        AppState.set('pendingRepair', data);
        Router.navigate('/slab/mark');
    });
});

// Keep old route working (for edit links)
Router.register('/repair/new', async (root) => {
    Router.navigate('/slab/new');
});

Router.register('/repair/:id/edit', async (root, params) => {
    root.innerHTML = '<div class="spinner"></div>';
    try {
        const repair = await API.getRepair(params.id);
        await renderRepairForm(root, repair);
    } catch (e) {
        root.innerHTML = `<div class="alert alert-danger">Error: ${e.message}</div>`;
    }
});

async function renderRepairForm(root, existing) {
    const isEdit = !!existing;
    const shift = AppState.get('activeShift');
    const shiftOps = shift ? shift.operators.filter(o => !o.clock_out).map(o => o.operator) : [];

    // Auto-fill operator from active shift (first clocked-in operator)
    const autoOperator = shiftOps.length > 0 ? shiftOps[0] : '';

    let reasonOptions = UNREPAIRABLE_REASONS.map(r =>
        `<option value="${r}">${r}</option>`
    ).join('');

    root.innerHTML = `
        <h2 class="mb-12">${isEdit ? 'Edit Repair #' + existing.id : 'Add Slab'}</h2>

        ${!isEdit ? `
        <div class="slab-type-toggle mb-12">
            <button class="slab-type-btn selected" data-type="repair">Repair</button>
            <button class="slab-type-btn" data-type="unrepairable">Unrepairable</button>
        </div>
        ` : ''}

        ${!isEdit ? `
        <div class="mb-12">
            <button class="btn btn-success btn-block btn-lg" id="scan-label-btn">
                <svg viewBox="0 0 24 24" width="22" height="22"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM6 20V4h7v5h5v11H6zm2-8h8v2H8v-2zm0 4h5v2H8v-2z" fill="currentColor"/></svg>
                Scan Label
            </button>
            <div class="scan-progress" id="scan-progress">
                <div class="scan-progress-track">
                    <div class="scan-progress-fill" id="scan-progress-fill"></div>
                </div>
                <div class="scan-progress-label" id="scan-progress-label"></div>
            </div>
        </div>
        ` : ''}

        <div id="duplicate-warning" class="alert alert-warning hidden"></div>

        <form id="repair-form">
            <input type="hidden" name="repair_date" value="${existing ? existing.repair_date : todayStr()}">

            <div class="form-columns">
                <div class="form-col-left">
                    <div class="form-group autocomplete-wrap">
                        <label class="form-label">Colour</label>
                        <input type="text" class="form-input" name="colour" id="colour-input" value="${existing ? existing.colour || '' : ''}" autocomplete="off">
                        <div class="autocomplete-list" id="colour-autocomplete"></div>
                    </div>
                    <div class="form-group">
                        <label class="form-label">Lot #</label>
                        <input type="text" class="form-input" name="lot_number" value="${existing ? existing.lot_number || '' : ''}" inputmode="numeric">
                    </div>
                    <div class="form-group">
                        <label class="form-label">Slab #</label>
                        <input type="text" class="form-input" name="slab_number" value="${existing ? existing.slab_number || '' : ''}" inputmode="numeric">
                    </div>
                </div>
                <div class="form-col-right">
                    <div class="form-group repair-only-fields">
                        <label class="form-label">Thickness (mm)</label>
                        <input type="number" step="0.1" class="form-input" name="thickness_mm" value="${existing ? existing.thickness_mm || '' : ''}">
                    </div>
                    <div class="form-group repair-only-fields">
                        <label class="form-label">Total Defects</label>
                        <input type="number" class="form-input" name="num_defects" value="${existing ? existing.num_defects : ''}" min="0">
                    </div>
                    <div class="form-group repair-only-fields">
                        <label class="form-label"># Missed Defects</label>
                        <input type="number" class="form-input" name="num_missed_defects" value="${existing ? existing.num_missed_defects : 0}" min="0">
                    </div>
                </div>
            </div>

            <input type="hidden" name="line" value="${existing ? existing.line || '' : ''}">

            <div class="repair-only-fields">
            <div class="form-group">
                <label class="form-label">Defect Type 1</label>
                <select class="form-select" name="defect_type_1" id="defect-type-1">
                    ${defectOptions(existing ? existing.defect_type_1 : '')}
                </select>
                <input type="text" class="form-input mt-8 hidden" id="custom-defect-1" placeholder="Custom defect code">
            </div>

            <div class="form-group">
                <label class="form-label">Defect Type 2 (optional)</label>
                <select class="form-select" name="defect_type_2" id="defect-type-2">
                    ${defectOptions(existing ? existing.defect_type_2 : '')}
                </select>
                <input type="text" class="form-input mt-8 hidden" id="custom-defect-2" placeholder="Custom defect code">
            </div>

            <div class="form-group">
                <label class="form-label">Defect Type 3 (optional)</label>
                <select class="form-select" name="defect_type_3" id="defect-type-3">
                    ${defectOptions(existing ? existing.defect_type_3 : '')}
                </select>
                <input type="text" class="form-input mt-8 hidden" id="custom-defect-3" placeholder="Custom defect code">
            </div>

            </div>

            ${isEdit ? `
            <div class="form-group repair-only-fields">
                <label class="form-label">Defect Locations</label>
                <p class="text-muted" style="font-size:12px;margin-bottom:6px;">Tap slab to mark defect locations. Tap marker to remove.</p>
                <div id="edit-slab-grid" class="edit-slab-grid-container"></div>
                <p class="text-muted text-center" style="font-size:11px;margin-top:4px;">Label is at the bottom of the slab.</p>
            </div>
            ` : ''}

            <div class="unrepairable-only-fields hidden">
                <div class="form-group">
                    <label class="form-label">Reason</label>
                    <select class="form-select" name="unrep_reason" id="unrep-reason-select">
                        <option value="">-- Select --</option>
                        ${reasonOptions}
                        <option value="Other">Other (Explain)</option>
                    </select>
                </div>
                <div class="form-group hidden" id="unrep-reason-other-group">
                    <label class="form-label">Explain</label>
                    <input type="text" class="form-input" name="unrep_reason_other" placeholder="Describe reason">
                </div>
            </div>

            <div class="form-group repair-only-fields">
                <label class="form-label">Remarks</label>
                <div class="flex gap-8 items-center">
                    <textarea class="form-textarea" name="remarks" id="remarks-textarea" style="flex:1">${existing ? existing.remarks || '' : ''}</textarea>
                    <div id="voice-btn-mount"></div>
                </div>
            </div>

            <input type="hidden" name="operator" value="${existing ? existing.operator || autoOperator : autoOperator}">
            <input type="hidden" name="barcode_raw" value="${existing ? existing.barcode_raw || '' : ''}">
            <input type="hidden" name="shift_id" value="${shift ? shift.id : ''}">
            <input type="hidden" name="is_double_repair" value="${existing ? existing.is_double_repair : 0}">
            <input type="hidden" name="previous_repair_id" value="${existing ? existing.previous_repair_id || '' : ''}">
            <input type="hidden" name="defect_locations" value='${existing ? existing.defect_locations || '[]' : '[]'}'>
            <input type="hidden" name="slab_type" value="repair">

            ${isEdit ? `
                <div class="form-group">
                    <label class="form-label">Edit Reason</label>
                    <input type="text" class="form-input" name="edit_reason" placeholder="Reason for edit">
                </div>
            ` : ''}

            <button type="submit" class="btn btn-success btn-block btn-lg mt-16" id="slab-submit-btn">
                ${isEdit ? 'Save Changes' : 'Mark Repairs'}
            </button>
        </form>
    `;

    // ---- Slab type toggle (Repair / Unrepairable) ----
    const slabTypeInput = root.querySelector('[name="slab_type"]');
    const submitBtn = document.getElementById('slab-submit-btn');
    root.querySelectorAll('.slab-type-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            root.querySelectorAll('.slab-type-btn').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            const type = btn.dataset.type;
            if (slabTypeInput) slabTypeInput.value = type;
            root.querySelectorAll('.repair-only-fields').forEach(el => el.classList.toggle('hidden', type !== 'repair'));
            root.querySelectorAll('.unrepairable-only-fields').forEach(el => el.classList.toggle('hidden', type !== 'unrepairable'));
            if (submitBtn) submitBtn.textContent = type === 'repair' ? 'Mark Repairs' : 'Submit Unrepairable';
        });
    });

    // ---- Unrepairable reason "Other" toggle ----
    const unrepReasonSel = document.getElementById('unrep-reason-select');
    if (unrepReasonSel) {
        unrepReasonSel.addEventListener('change', () => {
            const otherGroup = document.getElementById('unrep-reason-other-group');
            if (otherGroup) otherGroup.classList.toggle('hidden', unrepReasonSel.value !== 'Other');
        });
    }

    // ---- Voice button ----
    const voiceMount = document.getElementById('voice-btn-mount');
    const textarea = document.getElementById('remarks-textarea');
    voiceMount.appendChild(VoiceInput.createButton(textarea));

    // ---- Slab grid for edit mode ----
    if (isEdit) {
        const editGridMount = document.getElementById('edit-slab-grid');
        if (editGridMount) {
            const editDefectTypes = [
                { key: 1, code: existing.defect_type_1 || 'D1', colour: '#e74c3c' },
                { key: 2, code: existing.defect_type_2 || 'D2', colour: '#3498db' },
                { key: 3, code: existing.defect_type_3 || 'D3', colour: '#27ae60' },
                { key: 0, code: 'DNR', colour: '#000000', isX: true },
            ];
            const editSlabGrid = new SlabGrid(editGridMount, (markers) => {
                root.querySelector('[name="defect_locations"]').value = JSON.stringify(markers);
            }, editDefectTypes);
            // Load slab background image
            editSlabGrid.setSlabImage(slabImageUrl(existing.colour));
            // Load existing markers
            try {
                const existingMarkers = JSON.parse(existing.defect_locations || '[]');
                if (existingMarkers.length > 0) editSlabGrid.setMarkers(existingMarkers);
            } catch {}
            // Add flip button after the grid
            const flipBtn = document.createElement('button');
            flipBtn.className = 'btn btn-outline btn-sm';
            flipBtn.style.cssText = 'margin:4px auto;display:block;font-size:11px;';
            flipBtn.textContent = 'Flip Orientation';
            flipBtn.addEventListener('click', () => editSlabGrid.flip());
            editGridMount.parentNode.insertBefore(flipBtn, editGridMount.nextSibling);
        }
    }

    // ---- Colour autocomplete ----
    const colourInput = document.getElementById('colour-input');
    const colourList = document.getElementById('colour-autocomplete');
    let colourDebounce;

    colourInput.addEventListener('input', () => {
        clearTimeout(colourDebounce);
        colourDebounce = setTimeout(async () => {
            const q = colourInput.value.trim();
            if (q.length < 1) { colourList.classList.remove('open'); return; }
            try {
                const colours = await API.getColours(q);
                if (colours.length === 0) { colourList.classList.remove('open'); return; }
                colourList.innerHTML = colours.map(c =>
                    `<div class="autocomplete-item">${c}</div>`
                ).join('');
                colourList.classList.add('open');
            } catch { colourList.classList.remove('open'); }
        }, 200);
    });

    colourList.addEventListener('click', async (e) => {
        if (e.target.classList.contains('autocomplete-item')) {
            const selectedColour = e.target.textContent;
            colourInput.value = selectedColour;
            colourList.classList.remove('open');

            // Auto-suggest lot# from most recent repair with this colour
            if (!isEdit && !root.querySelector('[name="lot_number"]').value) {
                try {
                    const recent = await API.listRepairs({ colour: selectedColour, limit: 1 });
                    if (recent.length > 0 && recent[0].lot_number) {
                        root.querySelector('[name="lot_number"]').value = recent[0].lot_number;
                    }
                } catch {}
            }
        }
    });

    document.addEventListener('click', (e) => {
        if (!colourInput.contains(e.target) && !colourList.contains(e.target)) {
            colourList.classList.remove('open');
        }
    });

    // ---- Custom defect handling ----
    ['1', '2', '3'].forEach(n => {
        const sel = document.getElementById('defect-type-' + n);
        const custom = document.getElementById('custom-defect-' + n);
        sel.addEventListener('change', () => {
            custom.classList.toggle('hidden', sel.value !== '__custom');
            if (sel.value === '__custom') custom.focus();
        });
        // If existing value isn't in the list, show custom
        if (existing) {
            const val = existing['defect_type_' + n];
            if (val && ![...sel.options].some(o => o.value === val)) {
                sel.value = '__custom';
                custom.value = val;
                custom.classList.remove('hidden');
            }
        }
    });

    // ---- Duplicate check ----
    const lotInput = root.querySelector('[name="lot_number"]');
    const slabInput = root.querySelector('[name="slab_number"]');
    const dupWarn = document.getElementById('duplicate-warning');
    let dupDebounce;

    function checkDuplicate() {
        clearTimeout(dupDebounce);
        dupDebounce = setTimeout(async () => {
            const lot = lotInput.value.trim();
            const slab = slabInput.value.trim();
            if (!lot || !slab) return;
            try {
                const prev = await API.checkDuplicate(lot, slab);
                if (prev && (!existing || prev.id !== existing.id)) {
                    dupWarn.innerHTML = `<strong>Double Repair Detected!</strong> This slab (Lot ${lot}, Slab ${slab}) was previously repaired on ${prev.repair_date} by ${prev.operator || 'unknown'}.`;
                    dupWarn.classList.remove('hidden');
                    root.querySelector('[name="is_double_repair"]').value = '1';
                    root.querySelector('[name="previous_repair_id"]').value = prev.id;
                } else {
                    dupWarn.classList.add('hidden');
                    root.querySelector('[name="is_double_repair"]').value = '0';
                    root.querySelector('[name="previous_repair_id"]').value = '';
                }
            } catch {}
        }, 500);
    }

    lotInput.addEventListener('input', checkDuplicate);
    slabInput.addEventListener('input', checkDuplicate);

    // ---- Scan Full Label (server-side) ----
    const labelBtn = document.getElementById('scan-label-btn');
    const progressWrap = document.getElementById('scan-progress');
    const progressFill = document.getElementById('scan-progress-fill');
    const progressLabel = document.getElementById('scan-progress-label');

    // Compress image on canvas before uploading
    function compressImage(file, maxDim = 1200, quality = 0.75) {
        return new Promise((resolve) => {
            const url = URL.createObjectURL(file);
            const img = new Image();
            img.onload = () => {
                let w = img.width, h = img.height;
                const scale = Math.min(1, maxDim / Math.max(w, h));
                w = Math.round(w * scale);
                h = Math.round(h * scale);
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                canvas.toBlob(blob => {
                    URL.revokeObjectURL(url);
                    canvas.width = 1; canvas.height = 1;
                    if (!blob) { resolve(file); return; }
                    resolve(blob);
                }, 'image/jpeg', quality);
            };
            img.onerror = () => {
                URL.revokeObjectURL(url);
                resolve(file);
            };
            img.src = url;
        });
    }

    if (labelBtn) {
        labelBtn.addEventListener('click', async () => {
            // Open camera / file picker
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = 'image/*';
            input.capture = 'environment';

            input.onchange = async (e) => {
                const file = e.target.files[0];
                if (!file) return;

                labelBtn.textContent = 'Scanning...';
                labelBtn.disabled = true;
                if (progressWrap) {
                    progressFill.style.width = '30%';
                    progressLabel.textContent = 'Uploading...';
                    progressWrap.classList.add('active');
                }

                try {
                    // Compress and upload
                    const blob = await compressImage(file);
                    if (progressFill) progressFill.style.width = '60%';
                    if (progressLabel) progressLabel.textContent = 'Decoding...';

                    const imageFile = new File([blob], 'label.jpg', { type: 'image/jpeg' });
                    const f = await API.scanLabel(imageFile);

                    if (progressFill) progressFill.style.width = '100%';
                    if (progressLabel) progressLabel.textContent = 'Done';

                    if (f.error) {
                        App.showToast('Scan error: ' + f.error);
                        return;
                    }

                    const filled = [];

                    // Fill fields non-destructively
                    if (f.colour) {
                        const inp = root.querySelector('[name="colour"]');
                        if (!inp.value) { inp.value = f.colour; filled.push('colour'); }
                    }
                    if (f.line) {
                        const hid = root.querySelector('input[name="line"]');
                        if (hid) hid.value = f.line;
                    }
                    if (f.lot_number) {
                        if (!lotInput.value) { lotInput.value = f.lot_number; filled.push('lot'); }
                    }
                    if (f.slab_number) {
                        if (!slabInput.value) { slabInput.value = f.slab_number; filled.push('slab'); }
                    }
                    if (f.barcode_raw) {
                        const raw = root.querySelector('[name="barcode_raw"]');
                        if (!raw.value) raw.value = f.barcode_raw;
                    }
                    if (f.thickness_mm) {
                        const inp = root.querySelector('[name="thickness_mm"]');
                        if (!inp.value) { inp.value = f.thickness_mm; filled.push('thickness'); }
                    }
                    if (f.defect_type_1) {
                        const sel = document.getElementById('defect-type-1');
                        if (!sel.value) {
                            const exists = [...sel.options].some(o => o.value === f.defect_type_1);
                            if (exists) {
                                sel.value = f.defect_type_1;
                            } else {
                                sel.value = '__custom';
                                const custom = document.getElementById('custom-defect-1');
                                custom.value = f.defect_type_1;
                                custom.classList.remove('hidden');
                            }
                            filled.push('defect1');
                        }
                    }

                    // Trigger duplicate check if lot/slab were filled
                    if (f.lot_number || f.slab_number) checkDuplicate();

                    // Highlight unfilled fields after scan
                    const needsManual = [];
                    const fieldsToCheck = [
                        { name: 'colour', label: 'colour' },
                        { name: 'lot_number', label: 'lot #' },
                        { name: 'slab_number', label: 'slab #' },
                        { name: 'thickness_mm', label: 'thickness' },
                        { name: 'num_defects', label: 'total defects', alwaysHighlight: true },
                        { name: 'num_missed_defects', label: '# missed' },
                    ];
                    let firstAttention = null;
                    fieldsToCheck.forEach(fc => {
                        const inp = root.querySelector(`[name="${fc.name}"]`);
                        if (!inp) return;
                        if (fc.alwaysHighlight || !inp.value) {
                            inp.classList.add('needs-attention');
                            inp.addEventListener('focus', () => inp.classList.remove('needs-attention'), { once: true });
                            needsManual.push(fc.label);
                            if (!firstAttention) firstAttention = inp;
                        }
                    });
                    if (firstAttention) firstAttention.scrollIntoView({ behavior: 'smooth', block: 'center' });

                    if (filled.length > 0) {
                        const manualStr = needsManual.length > 0 ? ` Enter ${needsManual.join(' & ')}.` : '';
                        App.showToast(`Scanned: filled ${filled.join(', ')}.${manualStr}`);
                    } else if (f.barcode_decoded) {
                        App.showToast('Scanned — fields already set.');
                    } else {
                        App.showToast('Could not read barcode. Try again with better focus.');
                    }
                } catch (e) {
                    App.showToast('Label scan error: ' + e.message);
                } finally {
                    labelBtn.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zM6 20V4h7v5h5v11H6zm2-8h8v2H8v-2zm0 4h5v2H8v-2z" fill="currentColor"/></svg> Rescan Label`;
                    labelBtn.disabled = false;
                    if (progressWrap) {
                        setTimeout(() => progressWrap.classList.remove('active'), 600);
                    }
                }
            };

            input.click();
        });
    }

    // ---- Form submit ----
    document.getElementById('repair-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        const data = {};
        const slabType = (form.querySelector('[name="slab_type"]') || {}).value || 'repair';

        // Collect form values
        const fd = new FormData(form);
        for (const [key, val] of fd.entries()) {
            if (val !== '' && val !== null) data[key] = val;
        }

        // Handle custom defect codes
        if (data.defect_type_1 === '__custom') {
            data.defect_type_1 = document.getElementById('custom-defect-1').value.trim() || '';
        }
        if (data.defect_type_2 === '__custom') {
            data.defect_type_2 = document.getElementById('custom-defect-2').value.trim() || '';
        }
        if (data.defect_type_3 === '__custom') {
            data.defect_type_3 = document.getElementById('custom-defect-3').value.trim() || '';
        }
        if (!data.defect_type_2) delete data.defect_type_2;
        if (!data.defect_type_3) delete data.defect_type_3;

        // Numeric conversions
        if (data.line) data.line = parseInt(data.line);
        if (data.num_defects) data.num_defects = parseInt(data.num_defects);
        if (data.num_missed_defects) data.num_missed_defects = parseInt(data.num_missed_defects);
        if (data.thickness_mm) data.thickness_mm = parseFloat(data.thickness_mm);
        if (data.is_double_repair) data.is_double_repair = parseInt(data.is_double_repair);
        if (data.previous_repair_id) data.previous_repair_id = parseInt(data.previous_repair_id) || null;
        if (data.shift_id) data.shift_id = parseInt(data.shift_id) || null;

        // Validate
        if (!data.repair_date) {
            App.showToast('Date is required');
            return;
        }

        // Required fields for repairs
        if (slabType === 'repair' || isEdit) {
            const missing = [];
            if (!data.colour) missing.push('Colour');
            if (!data.lot_number) missing.push('Lot #');
            if (!data.slab_number) missing.push('Slab #');
            if (!data.num_defects && data.num_defects !== 0) missing.push('# Defects');
            if (!data.thickness_mm && data.thickness_mm !== 0) missing.push('Thickness');
            if (missing.length > 0) {
                App.showToast('Required: ' + missing.join(', '));
                // Highlight missing fields
                missing.forEach(label => {
                    const nameMap = { 'Colour': 'colour', 'Lot #': 'lot_number', 'Slab #': 'slab_number', '# Defects': 'num_defects', 'Thickness': 'thickness_mm' };
                    const inp = root.querySelector(`[name="${nameMap[label]}"]`);
                    if (inp) {
                        inp.classList.add('needs-attention');
                        inp.addEventListener('focus', () => inp.classList.remove('needs-attention'), { once: true });
                    }
                });
                return;
            }
        }

        try {
            if (isEdit) {
                // Edit mode — submit directly
                delete data.slab_type;
                data.edited_by = data.operator || 'unknown';
                await API.updateRepair(existing.id, data);
                App.showToast('Repair updated');
                Router.navigate('/log');
            } else if (slabType === 'unrepairable') {
                // Unrepairable — submit directly (no slab map needed)
                const unrepData = {
                    date: data.repair_date,
                    line: data.line,
                    lot_number: data.lot_number,
                    slab_number: data.slab_number,
                    colour: data.colour,
                    reason: form.querySelector('[name="unrep_reason"]').value,
                    reason_other: form.querySelector('[name="unrep_reason_other"]').value || null,
                    assessed_by: data.operator,
                    shift_id: data.shift_id,
                    barcode_raw: data.barcode_raw,
                };
                if (!unrepData.reason) {
                    App.showToast('Reason is required');
                    return;
                }
                const result = await OfflineSync.enqueue('unrepairable', unrepData);
                App.showToast(result.synced ? 'Unrepairable slab logged' : 'Saved offline — will sync when connected');
                form.reset();
                form.querySelector('[name="repair_date"]').value = todayStr();
                if (shift) form.querySelector('[name="shift_id"]').value = shift.id;
                if (autoOperator) form.querySelector('[name="operator"]').value = autoOperator;
                App.refreshShift();
            } else {
                // Repair — navigate to slab map page
                delete data.slab_type;
                delete data.unrep_reason;
                delete data.unrep_reason_other;
                AppState.set('pendingRepair', data);
                Router.navigate('/slab/mark');
            }
        } catch (err) {
            App.showToast('Error: ' + err.message);
        }
    });
}


// =============================================
// SCREEN: MARK REPAIRS (full-screen slab map)
// =============================================
Router.register('/slab/mark', (root) => {
    const data = AppState.get('pendingRepair');
    if (!data) {
        Router.navigate('/slab/new');
        return;
    }

    // Build defect type buttons based on what was selected in the form
    const defectTypes = [];
    if (data.defect_type_1) defectTypes.push({ key: 1, code: data.defect_type_1, colour: '#e74c3c', label: 'Type 1' });
    if (data.defect_type_2) defectTypes.push({ key: 2, code: data.defect_type_2, colour: '#3498db', label: 'Type 2' });
    if (data.defect_type_3) defectTypes.push({ key: 3, code: data.defect_type_3, colour: '#27ae60', label: 'Type 3' });
    // Always add "Did Not Repair" option
    defectTypes.push({ key: 0, code: 'DNR', colour: '#000000', label: 'Did Not Repair', isX: true });

    const defectBtnsHtml = defectTypes.map((dt, i) =>
        `<button class="defect-type-btn${i === 0 ? ' selected' : ''}" data-type="${dt.key}" style="--dt-colour: ${dt.colour}">
            <span class="dt-dot" style="background:${dt.colour}">${dt.isX ? '✕' : ''}</span>
            <span class="dt-label">${dt.code}</span>
        </button>`
    ).join('');

    root.innerHTML = `
        <div class="slab-mark-page">
            <p class="wizard-step-title">Step 4 of 4 — ${data.colour} / ${data.lot_number}-${data.slab_number}</p>
            <p class="text-muted text-center mb-4" style="font-size:12px;">Tap slab to mark defect locations. Tap marker to remove.</p>
            <div class="slab-mark-layout">
                <div class="slab-mark-left">
                    <div class="slab-grid-fullscreen" id="slab-grid-mount"></div>
                    <button class="btn btn-outline btn-sm" id="flip-slab-btn" style="margin:4px auto;display:block;font-size:11px;">Flip Orientation</button>
                </div>
                <div class="slab-mark-right">
                    <div class="defect-type-selector-side">${defectBtnsHtml}</div>
                    <div id="marker-list"></div>
                </div>
            </div>
            <div class="flex gap-8 mt-12">
                <button class="btn btn-outline btn-block" id="back-to-form-btn" style="flex:1">Back</button>
                <button class="btn btn-success btn-block btn-lg" id="submit-repair-btn" style="flex:2">Repaired</button>
            </div>
        </div>
    `;

    let activeDefectType = defectTypes[0].key;
    // Map to store notes keyed by marker index
    const markerNotes = {};
    // Map to store trial data keyed by marker index
    const markerTrialData = {};
    const isTrialMode = localStorage.getItem('trialMode') === 'on';

    // Heater letters A-K, panels, zones, temps
    const HEATER_LETTERS = 'ABCDEFGHIJK'.split('');
    const PANELS = ['1', '2'];
    const ZONES = ['1', '2', '3', '4', '5', '6', '7'];
    const TEMPS = [];
    for (let t = 180; t <= 280; t += 10) TEMPS.push(t);

    // Defect type selector
    root.querySelectorAll('.defect-type-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            root.querySelectorAll('.defect-type-btn').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
            activeDefectType = parseInt(btn.dataset.type);
        });
    });

    function getTypeInfo(key) {
        return defectTypes.find(dt => dt.key === key) || defectTypes[0];
    }

    function _showDefectDetailOverlay(idx) {
        const ti = getTypeInfo(slabGrid.getMarkers()[idx]?.defect_type);
        const td = markerTrialData[idx] || {};
        const note = markerNotes[idx] || '';

        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop';
        backdrop.style.cssText = 'align-items:flex-end';
        backdrop.innerHTML = `
            <div style="background:var(--bg-card);width:100%;max-width:500px;border-radius:16px 16px 0 0;padding:20px;max-height:85vh;overflow-y:auto;animation:slideUp 0.2s ease-out">
                <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px">
                    <span style="background:${ti.colour};color:#fff;width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px">${ti.isX ? '\u2715' : (idx + 1)}</span>
                    <span style="font-size:18px;font-weight:700">${ti.code}</span>
                    <span style="font-size:13px;color:var(--text-muted);margin-left:auto">Defect ${idx + 1}</span>
                </div>

                <div style="margin-bottom:16px">
                    <label style="font-size:13px;font-weight:600;display:block;margin-bottom:6px">Remarks</label>
                    <textarea class="form-input" id="defect-note-input" placeholder="Defect notes..." style="width:100%;font-size:15px;padding:10px;resize:none;height:80px">${note}</textarea>
                </div>

                ${isTrialMode ? `
                <div style="border-top:1px solid var(--border);padding-top:14px;margin-bottom:4px">
                    <div style="font-size:13px;font-weight:600;margin-bottom:10px;color:var(--primary)">Trial Data</div>

                    <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
                        <label style="min-width:65px;font-size:14px;color:var(--text-muted)">Recipe</label>
                        <span style="color:var(--text-muted);font-style:italic;font-size:13px">Coming soon</span>
                    </div>

                    <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
                        <label style="min-width:65px;font-size:14px;color:var(--text-muted)">Size</label>
                        <input type="number" class="form-input" id="trial-size-w" placeholder="W" inputmode="numeric" value="${td.size_w || ''}" style="width:70px;padding:8px">
                        <span style="color:var(--text-muted);font-size:16px">\u00D7</span>
                        <input type="number" class="form-input" id="trial-size-h" placeholder="H" inputmode="numeric" value="${td.size_h || ''}" style="width:70px;padding:8px">
                        <span style="color:var(--text-muted)">mm</span>
                    </div>

                    <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
                        <label style="min-width:65px;font-size:14px;color:var(--text-muted)">Rammer</label>
                        <input type="number" class="form-input" id="trial-rammer" placeholder="sec" inputmode="numeric" value="${td.rammer_time || ''}" style="width:90px;padding:8px">
                        <span style="color:var(--text-muted)">sec</span>
                    </div>

                    <div style="display:flex;gap:10px;margin-bottom:10px">
                        <div style="flex:1">
                            <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px">Heater</label>
                            <select class="form-select" id="trial-heater" style="width:100%;padding:8px">
                                <option value="">-</option>
                                ${HEATER_LETTERS.map(h => `<option value="${h}" ${td.heater === h ? 'selected' : ''}>${h}</option>`).join('')}
                            </select>
                        </div>
                        <div style="flex:1">
                            <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px">Panel</label>
                            <select class="form-select" id="trial-panel" style="width:100%;padding:8px">
                                <option value="">-</option>
                                ${PANELS.map(p => `<option value="${p}" ${td.panel === p ? 'selected' : ''}>${p}</option>`).join('')}
                            </select>
                        </div>
                        <div style="flex:1">
                            <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px">Zone</label>
                            <select class="form-select" id="trial-zone" style="width:100%;padding:8px">
                                <option value="">-</option>
                                ${ZONES.map(z => `<option value="${z}" ${td.zone === z ? 'selected' : ''}>${z}</option>`).join('')}
                            </select>
                        </div>
                    </div>

                    <div style="display:flex;gap:10px;margin-bottom:10px">
                        <div style="flex:1">
                            <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px">Temp</label>
                            <select class="form-select" id="trial-temp" style="width:100%;padding:8px">
                                <option value="">-</option>
                                ${TEMPS.map(t => `<option value="${t}" ${String(td.temperature) === String(t) ? 'selected' : ''}>${t}\u00B0</option>`).join('')}
                            </select>
                        </div>
                        <div style="flex:1">
                            <label style="font-size:12px;color:var(--text-muted);display:block;margin-bottom:4px">Cook Time</label>
                            <div style="display:flex;align-items:center;gap:6px">
                                <input type="number" class="form-input" id="trial-cook" placeholder="min" inputmode="numeric" value="${td.cook_time || ''}" style="width:100%;padding:8px">
                                <span style="color:var(--text-muted)">min</span>
                            </div>
                        </div>
                    </div>
                </div>
                ` : ''}

                <button class="btn btn-primary btn-block" id="defect-detail-done" style="padding:14px;font-size:16px;margin-top:12px">Done</button>
            </div>
        `;
        document.body.appendChild(backdrop);

        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) saveAndClose(); });

        function saveAndClose() {
            markerNotes[idx] = backdrop.querySelector('#defect-note-input').value;
            if (isTrialMode) {
                if (!markerTrialData[idx]) markerTrialData[idx] = {};
                markerTrialData[idx].size_w = backdrop.querySelector('#trial-size-w').value;
                markerTrialData[idx].size_h = backdrop.querySelector('#trial-size-h').value;
                markerTrialData[idx].rammer_time = backdrop.querySelector('#trial-rammer').value;
                markerTrialData[idx].heater = backdrop.querySelector('#trial-heater').value;
                markerTrialData[idx].panel = backdrop.querySelector('#trial-panel').value;
                markerTrialData[idx].zone = backdrop.querySelector('#trial-zone').value;
                markerTrialData[idx].temperature = backdrop.querySelector('#trial-temp').value;
                markerTrialData[idx].cook_time = backdrop.querySelector('#trial-cook').value;
            }
            backdrop.remove();
            renderMarkerList(slabGrid.getMarkers());
        }

        backdrop.querySelector('#defect-detail-done').addEventListener('click', saveAndClose);
    }

    function _trialSummary(idx) {
        const td = markerTrialData[idx];
        if (!td) return '';
        const parts = [];
        if (td.size_w && td.size_h) parts.push(`${td.size_w}\u00D7${td.size_h}mm`);
        if (td.heater) parts.push(`Heater ${td.heater}${td.panel ? '-P' + td.panel : ''}`);
        if (td.zone) parts.push(`Z${td.zone}`);
        if (td.temperature) parts.push(`${td.temperature}\u00B0`);
        if (td.cook_time) parts.push(`${td.cook_time}min`);
        return parts.length > 0 ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px">${parts.join(' \u00B7 ')}</div>` : '';
    }

    function _noteSummary(idx) {
        const note = markerNotes[idx];
        if (!note) return '';
        return `<div style="font-size:11px;color:var(--text);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${note}</div>`;
    }

    function renderMarkerList(markers) {
        const listEl = document.getElementById('marker-list');
        if (!markers || markers.length === 0) {
            listEl.innerHTML = '';
            return;
        }
        listEl.innerHTML = markers.map((m, i) => {
            const ti = getTypeInfo(m.defect_type);
            const hasData = markerNotes[i] || (isTrialMode && markerTrialData[i] && Object.keys(markerTrialData[i]).some(k => markerTrialData[i][k]));
            return `
                <div class="marker-card" data-idx="${i}" style="cursor:pointer">
                    <div class="marker-card-header">
                        <span class="marker-card-dot" style="background:${ti.colour}">${ti.isX ? '\u2715' : (i + 1)}</span>
                        <span class="marker-card-type">${ti.code}</span>
                        ${hasData ? '<svg viewBox="0 0 24 24" width="12" height="12" style="margin-left:auto;opacity:0.3"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z" fill="currentColor"/></svg>' : ''}
                        <button class="marker-card-remove" data-idx="${i}" title="Remove">&times;</button>
                    </div>
                    ${_noteSummary(i)}
                    ${isTrialMode ? _trialSummary(i) : ''}
                </div>
            `;
        }).join('');

        // Tap card to open full detail overlay
        listEl.querySelectorAll('.marker-card').forEach(card => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('.marker-card-remove')) return;
                _showDefectDetailOverlay(parseInt(card.dataset.idx));
            });
        });

        // Remove button handlers
        listEl.querySelectorAll('.marker-card-remove').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const idx = parseInt(e.target.dataset.idx);
                // Shift notes down
                const newNotes = {};
                Object.keys(markerNotes).forEach(k => {
                    const ki = parseInt(k);
                    if (ki < idx) newNotes[ki] = markerNotes[ki];
                    else if (ki > idx) newNotes[ki - 1] = markerNotes[ki];
                });
                Object.keys(markerNotes).forEach(k => delete markerNotes[k]);
                Object.assign(markerNotes, newNotes);
                // Shift trial data down
                const newTrial = {};
                Object.keys(markerTrialData).forEach(k => {
                    const ki = parseInt(k);
                    if (ki < idx) newTrial[ki] = markerTrialData[ki];
                    else if (ki > idx) newTrial[ki - 1] = markerTrialData[ki];
                });
                Object.keys(markerTrialData).forEach(k => delete markerTrialData[k]);
                Object.assign(markerTrialData, newTrial);
                slabGrid.removeMarker(idx);
            });
        });
    }

    const gridMount = document.getElementById('slab-grid-mount');
    const slabGrid = new SlabGrid(gridMount, (markers) => {
        renderMarkerList(markers);
    }, defectTypes);
    slabGrid.setActiveType(activeDefectType);

    // Load slab background image if available for this colour
    slabGrid.setSlabImage(slabImageUrl(data.colour));

    // Flip button
    document.getElementById('flip-slab-btn').addEventListener('click', () => slabGrid.flip());

    // Load previous repair's defect locations as grey ghost markers (double repair)
    // Lock to the original orientation so markers stay where they were placed
    if (data.previous_repair_id && parseInt(data.is_double_repair)) {
        API.getRepair(data.previous_repair_id).then(prev => {
            if (prev) {
                // Match the original flip state so ghost markers align correctly
                if (prev.slab_flipped && !slabGrid.flipped) {
                    slabGrid.flip();
                } else if (!prev.slab_flipped && slabGrid.flipped) {
                    slabGrid.flip();
                }
                if (prev.defect_locations) {
                    try {
                        const prevMarkers = JSON.parse(prev.defect_locations);
                        if (prevMarkers.length > 0) {
                            slabGrid.setGhostMarkers(prevMarkers);
                        }
                    } catch {}
                }
            }
        }).catch(() => {});
    }

    // Update grid when defect type changes
    root.querySelectorAll('.defect-type-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            slabGrid.setActiveType(parseInt(btn.dataset.type));
        });
    });

    document.getElementById('back-to-form-btn').addEventListener('click', () => {
        Router.navigate('/slab/step3');
    });

    document.getElementById('submit-repair-btn').addEventListener('click', () => {
        // Attach notes and trial data to markers
        const markers = slabGrid.getMarkers();
        markers.forEach((m, i) => {
            if (markerNotes[i]) m.note = markerNotes[i];
            if (isTrialMode && markerTrialData[i]) {
                const td = { ...markerTrialData[i] };
                delete td._expanded;
                if (Object.keys(td).length > 0) m.trial = td;
            }
        });
        data.defect_locations = JSON.stringify(markers);
        data.slab_flipped = slabGrid.flipped ? 1 : 0;
        _showConfirmModal(data);
    });

});

function _showConfirmModal(data) {
    const defectLabel = (code) => {
        if (!code) return '';
        const match = DEFECT_CODES.find(d => d.code === code);
        return match ? `${code} (${match.label || ''})` : code;
    };

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">Confirm Repair</div>
            <table style="width:100%;font-size:14px;">
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Colour</td><td style="padding:4px 0">${data.colour || '-'}</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Date</td><td style="padding:4px 0">${data.repair_date || '-'}</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Lot / Slab</td><td style="padding:4px 0">${data.lot_number || '-'} / ${data.slab_number || '-'}</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Thickness</td><td style="padding:4px 0">${data.thickness_mm ? data.thickness_mm + ' mm' : '-'}</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Defects</td><td style="padding:4px 0">${data.num_defects || 0} (${data.num_missed_defects || 0} missed)</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Type</td><td style="padding:4px 0">${defectLabel(data.defect_type_1)}${data.defect_type_2 ? ', ' + defectLabel(data.defect_type_2) : ''}${data.defect_type_3 ? ', ' + defectLabel(data.defect_type_3) : ''}</td></tr>
                <tr><td class="text-muted" style="padding:4px 8px 4px 0">Operator</td><td style="padding:4px 0">${data.operator || '-'}</td></tr>
                ${data.remarks ? `<tr><td class="text-muted" style="padding:4px 8px 4px 0">Remarks</td><td style="padding:4px 0">${data.remarks}</td></tr>` : ''}
            </table>
            <div class="flex gap-8 mt-16">
                <button class="btn btn-outline btn-block" id="confirm-back-btn" style="flex:1">Back</button>
                <button class="btn btn-success btn-block" id="confirm-submit-btn" style="flex:2">Confirm</button>
            </div>
        </div>
    `;
    document.body.appendChild(backdrop);

    // Close on backdrop tap
    backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) backdrop.remove();
    });

    document.getElementById('confirm-back-btn').addEventListener('click', () => backdrop.remove());

    document.getElementById('confirm-submit-btn').addEventListener('click', async () => {
        const btn = document.getElementById('confirm-submit-btn');
        btn.disabled = true;
        btn.textContent = 'Submitting...';
        try {
            const result = await OfflineSync.enqueue('repair', data);
            backdrop.remove();
            App.showToast(result.synced ? 'Repair saved' : 'Saved offline — will sync when connected');
            AppState.set('pendingRepair', null);
            App.refreshShift();
            Router.navigate('/slab/new');
        } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Confirm';
            App.showToast('Error: ' + err.message);
        }
    });
}


function _showUnrepairableModal(data) {
    const allReasons = [...UNREPAIRABLE_REASONS, 'Other (Please Explain)'];

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
        <div class="modal-content">
            <div class="modal-title">Mark Unrepairable</div>
            <div class="modal-body">
                <p style="margin:0 0 12px;font-size:14px;color:var(--text-muted)">${data.colour || '-'} / ${data.lot_number || '-'}-${data.slab_number || '-'}</p>
                <div class="form-group">
                    <label class="form-label">Reason</label>
                    <div id="unrep-reason-chips" style="display:flex;flex-wrap:wrap;gap:8px">
                        ${allReasons.map(r => `<button class="defect-chip" data-reason="${r}" type="button">${r}</button>`).join('')}
                    </div>
                </div>
                <div class="form-group hidden" id="unrep-modal-other-group">
                    <label class="form-label">Explain</label>
                    <input type="text" class="form-input" id="unrep-modal-other" placeholder="Describe reason">
                </div>
                <div class="flex gap-8 mt-16">
                    <button class="btn btn-outline btn-block" id="unrep-modal-cancel" style="flex:1">Cancel</button>
                    <button class="btn btn-danger btn-block" id="unrep-modal-submit" style="flex:2" disabled>Confirm Unrepairable</button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(backdrop);

    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    backdrop.querySelector('#unrep-modal-cancel').addEventListener('click', () => backdrop.remove());

    let selectedReason = '';
    const chipsContainer = backdrop.querySelector('#unrep-reason-chips');
    const otherGroup = backdrop.querySelector('#unrep-modal-other-group');
    const submitBtn = backdrop.querySelector('#unrep-modal-submit');

    chipsContainer.addEventListener('click', (e) => {
        const chip = e.target.closest('.defect-chip');
        if (!chip) return;
        chipsContainer.querySelectorAll('.defect-chip').forEach(c => c.classList.remove('selected'));
        chip.classList.add('selected');
        selectedReason = chip.dataset.reason;
        const isOther = selectedReason === 'Other (Please Explain)';
        otherGroup.classList.toggle('hidden', !isOther);
        if (isOther) backdrop.querySelector('#unrep-modal-other').focus();
        submitBtn.disabled = false;
    });

    submitBtn.addEventListener('click', async () => {
        if (!selectedReason) { App.showToast('Select a reason'); return; }
        const isOther = selectedReason === 'Other (Please Explain)';
        const reasonOther = backdrop.querySelector('#unrep-modal-other').value.trim();
        if (isOther && !reasonOther) { App.showToast('Explain the reason'); return; }

        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting...';

        const unrepData = {
            date: data.repair_date,
            line: data.line,
            lot_number: data.lot_number,
            slab_number: data.slab_number,
            colour: data.colour,
            reason: isOther ? 'Other' : selectedReason,
            reason_other: isOther ? reasonOther : null,
            assessed_by: data.operator,
            shift_id: data.shift_id,
            barcode_raw: data.barcode_raw,
        };

        try {
            const result = await OfflineSync.enqueue('unrepairable', unrepData);
            backdrop.remove();
            App.showToast(result.synced ? 'Unrepairable slab logged' : 'Saved offline — will sync when connected');
            AppState.set('pendingRepair', null);
            App.refreshShift();
            Router.navigate('/slab/new');
        } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Confirm Unrepairable';
            App.showToast('Error: ' + err.message);
        }
    });
}

// ---- Maintenance Log Modal ----
function _showMaintenanceModal(shift, issueType) {
    const operator = getMyOperator() || '';
    const initials = operator ? operator.split('(')[1]?.split(')')[0] || operator.split(' ')[0] : '';
    const today = todayStr();
    const isHeater = issueType === 'heater';

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `
        <div class="modal-content" style="max-width:380px">
            <div class="modal-title">${isHeater ? 'Report Heater Issue' : 'Report Non-Heater Issue'}</div>
            <div class="modal-body">
                ${isHeater ? `
                <div class="flex gap-8 mb-8">
                    <div style="flex:1"><label class="form-label">Panel</label>
                    <select class="form-select" id="maint-panel"><option value="">-</option><option>1</option><option>2</option></select></div>
                    <div style="flex:1"><label class="form-label">Zone</label>
                    <select class="form-select" id="maint-zone"><option value="">-</option>${[1,2,3,4,5,6,7].map(z => `<option>${z}</option>`).join('')}</select></div>
                    <div style="flex:1"><label class="form-label">Heater</label>
                    <select class="form-select" id="maint-heater"><option value="">-</option>${'ABCDEFGHIJK'.split('').map(h => `<option>${h}</option>`).join('')}</select></div>
                </div>
                ` : `
                <div class="mb-8"><label class="form-label">Asset</label>
                <input type="text" class="form-input" id="maint-asset" placeholder="e.g. Table #2, AC Unit, Rammer"></div>
                `}
                <div class="mb-8"><label class="form-label">Issue</label>
                <input type="text" class="form-input" id="maint-issue" placeholder="Describe the issue"></div>

                <div class="flex gap-8 mt-12">
                    <button class="btn btn-outline btn-block" id="maint-cancel" style="flex:1">Cancel</button>
                    <button class="btn btn-primary btn-block" id="maint-submit" style="flex:2">Submit</button>
                </div>
            </div>
        </div>
    `;
    document.body.appendChild(backdrop);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
    backdrop.querySelector('#maint-cancel').addEventListener('click', () => backdrop.remove());

    backdrop.querySelector('#maint-submit').addEventListener('click', async () => {
        const issue = backdrop.querySelector('#maint-issue').value.trim();
        if (!issue) { App.showToast('Describe the issue'); return; }

        const btn = backdrop.querySelector('#maint-submit');
        btn.disabled = true;
        btn.textContent = 'Submitting...';

        const data = {
            issue_type: issueType,
            issue_date: today,
            issue,
            logged_by: initials,
        };

        if (isHeater) {
            data.panel = backdrop.querySelector('#maint-panel').value || null;
            data.zone = backdrop.querySelector('#maint-zone').value || null;
            data.heater = backdrop.querySelector('#maint-heater').value || null;
        } else {
            data.asset = backdrop.querySelector('#maint-asset').value.trim() || null;
        }

        try {
            await API.createMaintenance(data);
            backdrop.remove();
            App.showToast('Maintenance issue logged');
        } catch (err) {
            btn.disabled = false;
            btn.textContent = 'Submit';
            App.showToast('Error: ' + err.message);
        }
    });
}

// Old unrepairable route — redirect to unified Add Slab
Router.register('/unrepairable/new', () => {
    Router.navigate('/slab/new');
});


// ---- Delete mode for log items ----
// No-op: swipe removed, delete handled via trash button in renderRepairs

function _deleteWithUndo(itemId, reloadFn, { type = 'repair' } = {}) {
    let undone = false;
    const deleteFn = type === 'unrepairable' ? API.deleteUnrepairable.bind(API) : API.deleteRepair.bind(API);
    const label = type === 'unrepairable' ? 'Unrepairable slab' : 'Repair';
    const timer = setTimeout(async () => {
        if (undone) return;
        try {
            await deleteFn(itemId);
        } catch (e) {
            App.showToast('Delete failed: ' + e.message);
            reloadFn();
        }
    }, 4000);

    // Show undo toast
    const existing = document.getElementById('undo-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'undo-toast';
    toast.className = 'undo-toast';
    toast.innerHTML = `
        <span>${label} deleted</span>
        <button id="undo-btn">Undo</button>
    `;
    document.body.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('visible'));

    toast.querySelector('#undo-btn').addEventListener('click', () => {
        undone = true;
        clearTimeout(timer);
        toast.classList.remove('visible');
        setTimeout(() => toast.remove(), 300);
        reloadFn();
    });

    // Auto-dismiss after 4s
    setTimeout(() => {
        if (!undone) {
            toast.classList.remove('visible');
            setTimeout(() => toast.remove(), 300);
        }
    }, 4000);
}

// =============================================
// SCREEN: VIEW LOG
// =============================================
Router.register('/log', async (root) => {
    const shift = AppState.get('activeShift');
    const defaultMode = 'search';

    root.innerHTML = `
        <h2 class="mb-8">Records</h2>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:12px">
            <button class="log-mode-btn active" id="mode-search-btn" style="padding:10px 8px;font-size:13px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer">Repair Log</button>
            <button class="log-mode-btn" id="mode-tasks-btn" style="padding:10px 8px;font-size:13px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer">Tasks</button>
            <button class="log-mode-btn" id="mode-comm-btn" style="padding:10px 8px;font-size:13px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer;position:relative">Comm Log<span id="comm-tab-badge" class="hidden" style="position:absolute;top:-6px;right:-2px;background:var(--danger);color:#fff;border-radius:50%;min-width:18px;height:18px;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;padding:0 4px"></span></button>
            <button class="log-mode-btn" id="mode-maint-btn" style="padding:10px 8px;font-size:13px;border:1px solid var(--border);border-radius:8px;background:var(--surface);cursor:pointer">Maint. Log</button>
        </div>

        <!-- Comm Log panel -->
        <div id="log-comm-panel" class="hidden">
            <div class="log-date-range mb-8">
                <input type="date" class="form-input" id="comm-date-from" value="${_daysAgo(30)}">
                <span class="text-muted" style="font-size:12px;padding:0 2px;">to</span>
                <input type="date" class="form-input" id="comm-date-to" value="${todayStr()}">
            </div>
            <div style="position:relative" class="mb-8">
                <svg viewBox="0 0 24 24" width="18" height="18" style="position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--text-muted)"><path d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z" fill="currentColor"/></svg>
                <input type="text" class="form-input" id="comm-search-input" placeholder="Search messages..." style="padding-left:34px">
            </div>
            <div id="comm-log-embed"><div class="spinner"></div></div>
        </div>

        <!-- Maintenance Log panel -->
        <div id="log-maint-panel" class="hidden">
            <div class="log-mode-toggle mb-8" style="border-color:var(--text-muted)">
                <button class="log-mode-btn maint-sub-tab active" id="maint-tab-heater" style="border-color:var(--text-muted)">Heater Issues</button>
                <button class="log-mode-btn maint-sub-tab" id="maint-tab-other" style="border-color:var(--text-muted)">Other Issues</button>
            </div>
            <div class="log-date-range mb-8">
                <input type="date" class="form-input" id="maint-date-from" value="${_daysAgo(90)}">
                <span class="text-muted" style="font-size:12px;padding:0 2px;">to</span>
                <input type="date" class="form-input" id="maint-date-to" value="${todayStr()}">
            </div>
            <div id="maint-log-list"><div class="spinner"></div></div>
        </div>

        <!-- Search Log panel -->
        <div id="log-search-panel" class="${defaultMode !== 'search' ? 'hidden' : ''}">
            <div class="log-date-range mb-8">
                <input type="date" class="form-input" id="search-date-from" value="${_daysAgo(7)}">
                <span class="text-muted" style="font-size:12px;padding:0 2px;">to</span>
                <input type="date" class="form-input" id="search-date-to" value="${todayStr()}">
            </div>
            <div id="search-tech-chips" class="tech-chips-bar mb-8">
                <span class="tech-chip active" data-op="">All</span>
            </div>
            <div class="log-filters mb-8">
                <select id="search-filter-colour"><option value="">All Colours</option></select>
                <select id="search-filter-lot"><option value="">All Lots</option></select>
                <select id="search-filter-grade">
                    <option value="">All Grades</option>
                    <option value="Pass">Pass</option>
                    <option value="Repair Mark">Repair Mark</option>
                    <option value="Unrepairable">Unrepairable</option>
                    <option value="Fail (Non-Repair Issue)">Fail (Non-Repair Issue)</option>
                    <option value="N/A">N/A</option>
                </select>
            </div>
            <div class="flex gap-8 mb-8">
                <button class="btn btn-sm btn-outline log-trash-btn" id="search-trash-btn" style="display:flex;align-items:center;gap:4px">
                    <svg viewBox="0 0 24 24" width="14" height="14"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" fill="currentColor"/></svg>
                    <span id="search-delete-count"></span>
                </button>
                <button class="btn btn-sm btn-danger hidden" id="search-delete-confirm-btn" style="display:flex;align-items:center;gap:4px">Delete Selected</button>
            </div>
            <div id="search-log-list"><div class="spinner"></div></div>
        </div>

        <!-- Task Records panel -->
        <div id="log-tasks-panel" class="hidden">
            <div class="log-mode-toggle mb-8" style="border-color:var(--text-muted)">
                <button class="log-mode-btn task-sub-tab active" id="tasks-tab-duty" style="border-color:var(--text-muted)">Duty Checklist</button>
                <button class="log-mode-btn task-sub-tab" id="tasks-tab-crane" style="border-color:var(--text-muted)">Crane Inspection</button>
            </div>
            <div class="log-date-range mb-8">
                <input type="date" class="form-input" id="tasks-date-from">
                <span class="text-muted" style="font-size:12px;padding:0 2px;">to</span>
                <input type="date" class="form-input" id="tasks-date-to">
            </div>
            <div id="tasks-table-wrap" style="overflow-x:auto"><div class="spinner"></div></div>
        </div>
    `;

    let mode = defaultMode;
    let selectedOp = '';
    let rangeOpen = true;

    // ---- Shared: render repair list into a container ----
    let _deleteMode = false;
    const _selectedForDelete = new Set();

    function renderRepairs(items, container, reloadFn, { numbered = false } = {}) {
        if (items.length === 0) {
            container.innerHTML = '<p class="text-muted text-center mt-16">No repairs found.</p>';
            return;
        }
        container.innerHTML = items.map((r, i) => {
            const isUnrep = r._type === 'unrepairable';
            const grade = isUnrep ? 'Unrepairable' : r.grade;
            const gradeBadge = grade ? `<span class="log-row-grade grade-${_gradeClass(grade)}">${grade}</span>` : '';
            const rowNum = numbered ? `<span class="log-row-num">${i + 1}</span>` : '';
            const op = isUnrep ? (r.assessed_by || '-') : (r.operator || '-');
            const key = (isUnrep ? 'u' : 'r') + r.id;
            const checked = _selectedForDelete.has(key) ? 'checked' : '';
            return `
                <div class="log-row" data-id="${r.id}" data-type="${isUnrep ? 'unrepairable' : 'repair'}" data-key="${key}">
                    ${_deleteMode ? `<input type="checkbox" class="del-checkbox" data-key="${key}" ${checked} style="flex:0 0 20px;width:20px;height:20px;accent-color:var(--danger)">` : ''}
                    ${rowNum}
                    <span class="log-row-colour">${r.colour || '-'}</span>
                    <span class="log-row-lot">${r.lot_number || '-'}</span>
                    <span class="log-row-slab">${r.slab_number || '-'}</span>
                    <span class="log-row-op">${op}</span>
                    ${gradeBadge}
                    ${r.is_double_repair ? '<span class="log-row-grade grade-warn">2x</span>' : ''}
                </div>
            `;
        }).join('');

        container.querySelectorAll('.log-row').forEach(el => {
            el.addEventListener('click', (e) => {
                if (_deleteMode) {
                    const cb = el.querySelector('.del-checkbox');
                    if (cb && e.target !== cb) { cb.checked = !cb.checked; cb.dispatchEvent(new Event('change')); }
                    return;
                }
                if (el.dataset.type === 'unrepairable') {
                    showUnrepairableDetail(el.dataset.id);
                } else {
                    showRepairDetail(el.dataset.id);
                }
            });
        });

        container.querySelectorAll('.del-checkbox').forEach(cb => {
            cb.addEventListener('change', () => {
                if (cb.checked) _selectedForDelete.add(cb.dataset.key);
                else _selectedForDelete.delete(cb.dataset.key);
                _updateDeleteCount();
            });
        });
    }

    function _updateDeleteCount() {
        const label = _selectedForDelete.size > 0 ? `(${_selectedForDelete.size})` : '';
        const sc = document.getElementById('shift-delete-count');
        const se = document.getElementById('search-delete-count');
        if (sc) sc.textContent = label;
        if (se) se.textContent = label;
        // Show/hide confirm buttons
        const scb = document.getElementById('shift-delete-confirm-btn');
        const seb = document.getElementById('search-delete-confirm-btn');
        if (scb) scb.classList.toggle('hidden', _selectedForDelete.size === 0);
        if (seb) seb.classList.toggle('hidden', _selectedForDelete.size === 0);
    }

    // ---- My Shift: load ----
    async function loadShiftLog() {
        const list = document.getElementById('shift-log-list');
        if (!shift) {
            list.innerHTML = '<p class="text-muted text-center mt-16">No active shift.</p>';
            return;
        }
        list.innerHTML = '<div class="spinner"></div>';
        try {
            const [repairs, unreps] = await Promise.all([
                API.listRepairs({ shift_id: shift.id }),
                API.listUnrepairable({ shift_id: shift.id }),
            ]);
            // Tag each item with its type
            repairs.forEach(r => r._type = 'repair');
            unreps.forEach(r => r._type = 'unrepairable');
            // Merge and sort by created_at ascending (order logged)
            const all = [...repairs, ...unreps].sort((a, b) =>
                (a.created_at || '').localeCompare(b.created_at || '')
            );
            renderRepairs(all, list, loadShiftLog, { numbered: true });
        } catch (e) {
            list.innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
        }
    }

    // ---- Build operator name → short_code map ----
    let opCodeMap = {};
    try {
        const allOps = await API.getOperators();
        allOps.forEach(o => { opCodeMap[o.name] = o.short_code || o.name; });
    } catch {}

    // ---- Search Log: fetch tech chips for date range ----
    async function loadTechChips() {
        const dateFrom = document.getElementById('search-date-from').value;
        const dateTo = rangeOpen ? document.getElementById('search-date-to').value : dateFrom;
        const chipBar = document.getElementById('search-tech-chips');
        try {
            const ops = await API.getRepairOperators({ date_from: dateFrom, date_to: dateTo });
            selectedOp = '';
            let html = '<span class="tech-chip active" data-op="">All</span>';
            ops.forEach(name => {
                const code = opCodeMap[name] || name;
                html += `<span class="tech-chip" data-op="${name}" title="${name}">${code}</span>`;
            });
            chipBar.innerHTML = html;
            // Attach click handlers
            chipBar.querySelectorAll('.tech-chip').forEach(chip => {
                chip.addEventListener('click', () => {
                    chipBar.querySelectorAll('.tech-chip').forEach(c => c.classList.remove('active'));
                    chip.classList.add('active');
                    selectedOp = chip.dataset.op;
                    loadSearchLog();
                });
            });
        } catch {
            chipBar.innerHTML = '<span class="tech-chip active" data-op="">All</span>';
        }
    }

    // ---- Search Log: load ----
    async function loadSearchLog() {
        const list = document.getElementById('search-log-list');
        list.innerHTML = '<div class="spinner"></div>';
        const dateFrom = document.getElementById('search-date-from').value;
        const dateTo = rangeOpen ? document.getElementById('search-date-to').value : dateFrom;

        const colourSel = document.getElementById('search-filter-colour');
        const lotSel = document.getElementById('search-filter-lot');
        const gradeSel = document.getElementById('search-filter-grade');
        const selColour = colourSel.value;
        const selLot = lotSel.value;
        const selGrade = gradeSel.value;

        const params = {};
        if (dateFrom) params.date_from = dateFrom;
        if (dateTo) params.date_to = dateTo;
        if (selectedOp) params.operator = selectedOp;

        try {
            // Fetch repairs and unrepairable in parallel
            const unrepParams = {};
            if (dateFrom) unrepParams.date_from = dateFrom;
            if (dateTo) unrepParams.date_to = dateTo;

            const [repairsRaw, unrepsRaw] = await Promise.all([
                API.listRepairs(params),
                API.listUnrepairable(unrepParams),
            ]);

            // Tag items
            repairsRaw.forEach(r => r._type = 'repair');
            unrepsRaw.forEach(r => { r._type = 'unrepairable'; r.grade = 'Unrepairable'; });

            // Filter unrepairable by operator if selected
            let unreps = unrepsRaw;
            if (selectedOp) {
                unreps = unreps.filter(r => r.assessed_by === selectedOp);
            }

            let all = [...repairsRaw, ...unreps];

            // Populate colour dropdown from all results
            const colours = [...new Set(all.map(r => r.colour).filter(Boolean))].sort();
            colourSel.innerHTML = '<option value="">All Colours</option>' +
                colours.map(c => `<option value="${c}"${c === selColour ? ' selected' : ''}>${c}</option>`).join('');

            // Populate lot dropdown from results (tied to selected colour)
            const lotsSource = selColour ? all.filter(r => r.colour === selColour) : all;
            const lots = [...new Set(lotsSource.map(r => r.lot_number).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
            lotSel.innerHTML = '<option value="">All Lots</option>' +
                lots.map(l => `<option value="${l}"${l === selLot ? ' selected' : ''}>${l}</option>`).join('');

            // Apply filters
            if (selColour) {
                all = all.filter(r => r.colour === selColour);
            }
            if (selLot) {
                all = all.filter(r => r.lot_number === selLot);
            }
            if (selGrade) {
                all = all.filter(r => {
                    const g = r._type === 'unrepairable' ? 'Unrepairable' : (r.grade || '');
                    return g === selGrade;
                });
            }

            // Sort by created_at descending (newest first for search)
            all.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));

            renderRepairs(all, list, loadSearchLog);
        } catch (e) {
            list.innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
        }
    }

    // ---- Task Records: helpers ----
    let tasksSubTab = 'dutyChecklist';

    function _getDefaultRange() {
        return { from: _daysAgo(3), to: todayStr() };
    }

    // Set default dates to today and 3 days prior
    const weekRange = _getDefaultRange();
    document.getElementById('tasks-date-from').value = weekRange.from;
    document.getElementById('tasks-date-to').value = weekRange.to;

    function _getDaysInRange(from, to) {
        const days = [];
        const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        let d = new Date(from + 'T00:00:00');
        const end = new Date(to + 'T00:00:00');
        while (d <= end) {
            days.push({ date: d.toISOString().slice(0, 10), label: dayNames[d.getDay()] });
            d.setDate(d.getDate() + 1);
        }
        return days;
    }

    // ---- Task Records: load table ----
    async function loadTaskRecords() {
        const wrap = document.getElementById('tasks-table-wrap');
        wrap.innerHTML = '<div class="spinner"></div>';
        const dateFrom = document.getElementById('tasks-date-from').value;
        const dateTo = document.getElementById('tasks-date-to').value;

        try {
            const records = await API.listTaskRecords({ from: dateFrom, to: dateTo, task_type: tasksSubTab });
            const items = tasksSubTab === 'dutyChecklist' ? DUTY_ITEMS : CRANE_ITEMS;
            const flat = [];
            items.forEach(sec => sec.items.forEach(item => {
                const obj = typeof item === 'string' ? { label: item } : item;
                flat.push({ section: sec.section, label: obj.label });
            }));
            const days = _getDaysInRange(dateFrom, dateTo);

            // Build columns: one per shift record, grouped by date
            // Each column = { date, dayLabel, rec, isFirstOfDate }
            const columns = [];
            const byDate = {};
            records.forEach(r => {
                if (!byDate[r.date]) byDate[r.date] = [];
                byDate[r.date].push(r);
            });

            days.forEach(d => {
                const recs = byDate[d.date] || [];
                if (recs.length === 0) {
                    // Empty column for days with no records
                    columns.push({ date: d.date, dayLabel: d.label, rec: null, isFirstOfDate: true, isLastOfDate: true });
                } else {
                    recs.forEach((rec, idx) => {
                        columns.push({
                            date: d.date, dayLabel: d.label, rec,
                            isFirstOfDate: idx === 0,
                            isLastOfDate: idx === recs.length - 1
                        });
                    });
                }
            });

            const totalCols = columns.length + 1;

            // Build table — operator initials at top
            let html = '<table class="task-grid-table"><thead>';
            // Day header row (colspan for multi-shift days)
            html += '<tr><th class="task-grid-item-col" rowspan="2">Item</th>';
            days.forEach(d => {
                const count = (byDate[d.date] || []).length || 1;
                html += `<th class="task-grid-day-col" colspan="${count}">${d.label}<br><span style="font-size:10px;font-weight:400">${d.date.slice(5)}</span></th>`;
            });
            html += '</tr>';
            // Operator initials row
            html += '<tr>';
            columns.forEach(col => {
                const code = col.rec ? col.rec.operator.split(', ').map(n => opCodeMap[n.trim()] || n.trim()).join(', ') : '';
                const borderLeft = col.isFirstOfDate ? 'border-left:2px solid var(--text-muted);' : '';
                html += `<th class="task-grid-op-col" style="${borderLeft}">${code}</th>`;
            });
            html += '</tr></thead><tbody>';

            let currentSection = '';
            for (let i = 0; i < flat.length; i++) {
                const item = flat[i];
                if (item.section !== currentSection) {
                    currentSection = item.section;
                    html += `<tr class="task-grid-section"><td class="task-grid-section-label">${currentSection}</td><td colspan="${totalCols - 1}"></td></tr>`;
                }
                html += `<tr><td class="task-grid-item-cell">${item.label}</td>`;
                columns.forEach(col => {
                    let ans = '';
                    if (col.rec) {
                        let answers = {};
                        try { answers = typeof col.rec.answers === 'string' ? JSON.parse(col.rec.answers) : (col.rec.answers || {}); } catch {}
                        ans = answers[i] || '';
                    }
                    let cellClass = 'task-grid-cell';
                    let cellText = '';
                    if (ans === 'yes') { cellClass += ' tg-yes'; cellText = '\u2713'; }
                    else if (ans === 'no') { cellClass += ' tg-no'; cellText = '\u2717'; }
                    else if (ans === 'na') { cellClass += ' tg-na'; cellText = 'N/A'; }
                    const borderLeft = col.isFirstOfDate ? 'border-left:2px solid var(--text-muted);' : '';
                    html += `<td class="${cellClass}" style="${borderLeft}">${cellText}</td>`;
                });
                html += '</tr>';
            }

            // Comments row (only if any exist)
            const hasComments = records.some(r => r.comments);
            if (hasComments) {
                html += `<tr class="task-grid-section"><td class="task-grid-section-label">Comments</td><td colspan="${totalCols - 1}"></td></tr><tr><td class="task-grid-item-cell">Comments</td>`;
                columns.forEach(col => {
                    const comment = col.rec && col.rec.comments ? col.rec.comments : '';
                    const borderLeft = col.isFirstOfDate ? 'border-left:2px solid var(--text-muted);' : '';
                    html += `<td class="task-grid-cell" style="font-size:10px;max-width:60px;overflow:hidden;text-overflow:ellipsis;${borderLeft}" title="${comment.replace(/"/g, '&quot;')}">${comment}</td>`;
                });
                html += '</tr>';
            }

            html += '</tbody></table>';

            if (records.length === 0) {
                wrap.innerHTML = '<p class="text-muted text-center mt-16">No task records found.</p>';
                return;
            }
            wrap.innerHTML = html;

            // Click on day header to view record detail
            wrap.querySelectorAll('.task-grid-op-col').forEach((th, idx) => {
                const col = columns[idx];
                if (!col.rec) return;
                th.style.cursor = 'pointer';
                th.addEventListener('click', () => showTaskRecordDetail(col.rec));
            });
        } catch (e) {
            wrap.innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
        }
    }

    function showTaskRecordDetail(rec) {
        const typeLabel = rec.task_type === 'dutyChecklist' ? 'Duty Checklist' : rec.task_type === 'craneInspection' ? 'Crane Inspection' : rec.task_type;
        const items = rec.task_type === 'dutyChecklist' ? DUTY_ITEMS : CRANE_ITEMS;
        const flat = [];
        items.forEach(sec => sec.items.forEach(item => {
            const obj = typeof item === 'string' ? { label: item } : item;
            flat.push({ section: sec.section, label: obj.label });
        }));

        let answers = {};
        try { answers = typeof rec.answers === 'string' ? JSON.parse(rec.answers) : (rec.answers || {}); } catch {}

        let currentSection = '';
        let bodyHtml = '';
        for (let i = 0; i < flat.length; i++) {
            const item = flat[i];
            if (item.section !== currentSection) {
                currentSection = item.section;
                bodyHtml += `<div style="font-weight:700;font-size:14px;margin:10px 0 4px;color:var(--primary)">${currentSection}</div>`;
            }
            const ans = answers[i] || '-';
            const color = ans === 'yes' ? 'var(--success)' : ans === 'no' ? 'var(--danger)' : 'var(--text-muted)';
            const label = ans === 'yes' ? '\u2713' : ans === 'no' ? '\u2717' : ans === 'na' ? 'N/A' : '-';
            bodyHtml += `
                <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 0;border-bottom:1px solid var(--border)">
                    <span style="font-size:13px;flex:1">${item.label}</span>
                    <span style="font-weight:700;font-size:13px;color:${color};min-width:36px;text-align:right">${label}</span>
                </div>`;
        }
        if (rec.comments) {
            bodyHtml += `<div style="margin-top:10px;padding:8px;background:var(--bg);border-radius:6px;font-size:13px"><strong>Comments:</strong> ${rec.comments}</div>`;
        }

        App.showModal(`${typeLabel} — ${rec.operator}`, `
            <div class="text-muted" style="font-size:12px;margin-bottom:8px">${rec.date}</div>
            ${bodyHtml}
        `);
    }

    // ---- Task sub-tabs ----
    document.getElementById('tasks-tab-duty').addEventListener('click', () => {
        if (tasksSubTab === 'dutyChecklist') return;
        tasksSubTab = 'dutyChecklist';
        document.getElementById('tasks-tab-duty').classList.add('active');
        document.getElementById('tasks-tab-crane').classList.remove('active');
        loadTaskRecords();
    });
    document.getElementById('tasks-tab-crane').addEventListener('click', () => {
        if (tasksSubTab === 'craneInspection') return;
        tasksSubTab = 'craneInspection';
        document.getElementById('tasks-tab-crane').classList.add('active');
        document.getElementById('tasks-tab-duty').classList.remove('active');
        loadTaskRecords();
    });

    // ---- Mode toggle ----
    const allPanels = ['log-search-panel', 'log-tasks-panel', 'log-comm-panel', 'log-maint-panel'];
    const allBtns = ['mode-search-btn', 'mode-tasks-btn', 'mode-comm-btn', 'mode-maint-btn'];
    function switchMode(newMode) {
        if (mode === newMode) return;
        mode = newMode;
        allBtns.forEach(id => document.getElementById(id).classList.remove('active'));
        allPanels.forEach(id => document.getElementById(id).classList.add('hidden'));
        if (newMode === 'search') {
            document.getElementById('mode-search-btn').classList.add('active');
            document.getElementById('log-search-panel').classList.remove('hidden');
            loadTechChips().then(() => loadSearchLog());
        } else if (newMode === 'tasks') {
            document.getElementById('mode-tasks-btn').classList.add('active');
            document.getElementById('log-tasks-panel').classList.remove('hidden');
            loadTaskRecords();
        } else if (newMode === 'comm') {
            document.getElementById('mode-comm-btn').classList.add('active');
            document.getElementById('log-comm-panel').classList.remove('hidden');
            const ctb = document.getElementById('comm-tab-badge');
            if (ctb) ctb.classList.add('hidden');
            loadCommLogEmbed();
        } else if (newMode === 'maint') {
            document.getElementById('mode-maint-btn').classList.add('active');
            document.getElementById('log-maint-panel').classList.remove('hidden');
            loadMaintenanceLog();
        }
    }
    document.getElementById('mode-search-btn').addEventListener('click', () => switchMode('search'));
    document.getElementById('mode-tasks-btn').addEventListener('click', () => switchMode('tasks'));
    document.getElementById('mode-comm-btn').addEventListener('click', () => switchMode('comm'));
    document.getElementById('mode-maint-btn').addEventListener('click', () => switchMode('maint'));

    // ---- Maintenance Log ----
    let maintSubTab = 'heater';

    let _maintItems = [];

    async function loadMaintenanceLog() {
        const list = document.getElementById('maint-log-list');
        list.innerHTML = '<div class="spinner"></div>';
        try {
            _maintItems = await API.listMaintenance({ issue_type: maintSubTab });
            _renderMaintFiltered();
        } catch (err) {
            list.innerHTML = `<p class="text-muted text-center">Error: ${err.message}</p>`;
        }
    }

    function _renderMaintFiltered() {
        const list = document.getElementById('maint-log-list');
        const dateFrom = document.getElementById('maint-date-from')?.value || '';
        const dateTo = document.getElementById('maint-date-to')?.value || '';

        let items = _maintItems;
        if (dateFrom || dateTo) {
            items = items.filter(item => {
                const d = item.issue_date || '';
                if (dateFrom && d < dateFrom) return false;
                if (dateTo && d > dateTo) return false;
                return true;
            });
        }

        if (items.length === 0) {
            list.innerHTML = '<p class="text-muted text-center mt-16">No maintenance issues found.</p>';
            return;
        }

        list.innerHTML = items.map(item => {
            const location = item.issue_type === 'heater'
                ? [item.panel ? 'P' + item.panel : '', item.zone ? 'Z' + item.zone : '', item.heater ? 'Heater ' + item.heater : ''].filter(Boolean).join(' ')
                : (item.asset || '-');
            const status = item.date_completed
                ? '<span style="color:var(--success);font-weight:600">Completed</span>'
                : item.work_order
                    ? '<span style="color:var(--primary);font-weight:600">WO Submitted</span>'
                    : '<span style="color:var(--danger);font-weight:600">No WO</span>';
            const lastUpdated = item.date_completed || item.date_submitted || item.created_at || '';
            const updatedLabel = lastUpdated ? lastUpdated.slice(0, 10) : '';
            return `<div class="card" data-mid="${item.id}" style="padding:12px;margin-bottom:8px;cursor:pointer">
                <div class="flex justify-between items-center" style="margin-bottom:4px">
                    <span style="font-weight:700;font-size:14px">${location || 'Issue'}</span>
                    <span style="font-size:11px;color:var(--text-muted)">${updatedLabel}</span>
                </div>
                <div style="font-size:14px;line-height:1.4;margin-bottom:6px">${item.issue}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px">
                    <span>${status}${item.work_order ? ' · WO#' + item.work_order : ''}</span>
                    <span style="color:var(--text-muted)">${item.issue_date || '-'}${item.logged_by ? ' (' + item.logged_by + ')' : ''}</span>
                </div>
            </div>`;
        }).join('');

        list.querySelectorAll('.card[data-mid]').forEach(card => {
            card.addEventListener('click', () => _showMaintenanceDetail(card.dataset.mid, _maintItems));
        });
    }

    function _showMaintenanceDetail(id, items) {
        const item = items.find(i => String(i.id) === String(id));
        if (!item) return;
        const isHeater = item.issue_type === 'heater';
        const statusLabel = item.date_completed
            ? '<span style="color:var(--success);font-weight:600">Completed</span>'
            : item.work_order
                ? '<span style="color:var(--primary);font-weight:600">WO Submitted</span>'
                : '<span style="color:var(--danger);font-weight:600">No WO</span>';

        const backdrop = document.createElement('div');
        backdrop.className = 'modal-backdrop';
        backdrop.innerHTML = `
            <div class="modal-content">
                <div class="modal-title">${isHeater ? 'Heater Issue' : 'Other Issue'} #${item.id}</div>
                <div class="modal-body">
                    <table style="width:100%;font-size:13px">
                        <tr><td class="text-muted" style="padding:3px 8px 3px 0">Status</td><td>${statusLabel}</td></tr>
                        <tr><td class="text-muted" style="padding:3px 8px 3px 0">Issue Date</td><td>${item.issue_date || '-'}${item.logged_by ? ' (' + item.logged_by + ')' : ''}</td></tr>
                        ${isHeater ? `
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">Panel</td><td>${item.panel || '-'}</td></tr>
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">Zone</td><td>${item.zone || '-'}</td></tr>
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">Heater</td><td>${item.heater || '-'}</td></tr>
                        ` : `
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">Asset</td><td>${item.asset || '-'}</td></tr>
                        `}
                        <tr><td class="text-muted" style="padding:3px 8px 3px 0">Issue</td><td>${item.issue}</td></tr>
                        <tr><td class="text-muted" style="padding:3px 8px 3px 0">Work Order</td><td>${item.work_order || '-'}</td></tr>
                        ${item.date_completed ? `
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">Completed</td><td>${item.date_completed}${item.completed_by ? ' (' + item.completed_by + ')' : ''}</td></tr>
                            <tr><td class="text-muted" style="padding:3px 8px 3px 0">What was done</td><td>${item.resolved_notes || '-'}</td></tr>
                        ` : ''}
                    </table>

                    ${!item.date_completed ? `
                        <div style="border-top:1px solid var(--border);margin-top:12px;padding-top:12px;display:flex;flex-direction:column;gap:8px">
                            ${!item.work_order ? `
                                <div>
                                    <label class="form-label">Add Work Order #</label>
                                    <div class="flex gap-8">
                                        <input type="text" class="form-input" id="maint-add-wo" placeholder="WO #" style="flex:1">
                                        <button class="btn btn-primary" id="maint-wo-btn">Submit WO</button>
                                    </div>
                                </div>
                            ` : ''}
                            <div>
                                <label class="form-label">What was done to fix this?</label>
                                <input type="text" class="form-input mb-8" id="resolve-notes" placeholder="Describe the fix / repair performed">
                                <button class="btn btn-success btn-block" id="resolve-btn">Mark Completed</button>
                            </div>
                        </div>
                    ` : ''}
                    <div class="flex gap-8 mt-12">
                        <button class="btn btn-outline btn-block" id="maint-detail-close">Close</button>
                        <button class="btn btn-danger" id="maint-detail-delete" style="flex-shrink:0">Delete</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(backdrop);
        backdrop.addEventListener('click', (e) => { if (e.target === backdrop) backdrop.remove(); });
        backdrop.querySelector('#maint-detail-close').addEventListener('click', () => backdrop.remove());

        // Add WO# handler
        const woBtn = backdrop.querySelector('#maint-wo-btn');
        if (woBtn) {
            woBtn.addEventListener('click', async () => {
                const wo = backdrop.querySelector('#maint-add-wo').value.trim();
                if (!wo) { App.showToast('Enter a WO #'); return; }
                woBtn.disabled = true;
                try {
                    await API.updateMaintenance(item.id, {
                        work_order: wo,
                        date_submitted: todayStr(),
                    });
                    backdrop.remove();
                    App.showToast('Work order submitted');
                    loadMaintenanceLog();
                } catch (err) {
                    woBtn.disabled = false;
                    App.showToast('Error: ' + err.message);
                }
            });
        }

        const resolveBtn = backdrop.querySelector('#resolve-btn');
        if (resolveBtn) {
            resolveBtn.addEventListener('click', async () => {
                const notes = backdrop.querySelector('#resolve-notes').value.trim();
                resolveBtn.disabled = true;
                resolveBtn.textContent = 'Saving...';
                const currentOp = getMyOperator() || '';
                const completerInitials = currentOp ? currentOp.split('(')[1]?.split(')')[0] || currentOp.split(' ')[0] : '';
                try {
                    await API.updateMaintenance(item.id, {
                        date_completed: todayStr(),
                        resolved_notes: notes || 'Resolved',
                        completed_by: completerInitials,
                    });
                    backdrop.remove();
                    App.showToast('Issue completed');
                    loadMaintenanceLog();
                } catch (err) {
                    resolveBtn.disabled = false;
                    resolveBtn.textContent = 'Mark Completed';
                    App.showToast('Error: ' + err.message);
                }
            });
        }

        backdrop.querySelector('#maint-detail-delete').addEventListener('click', async () => {
            if (!confirm('Delete this maintenance record?')) return;
            try {
                await API.deleteMaintenance(item.id);
                backdrop.remove();
                App.showToast('Deleted');
                loadMaintenanceLog();
            } catch (err) {
                App.showToast('Error: ' + err.message);
            }
        });
    }

    document.getElementById('maint-tab-heater').addEventListener('click', () => {
        if (maintSubTab === 'heater') return;
        maintSubTab = 'heater';
        document.getElementById('maint-tab-heater').classList.add('active');
        document.getElementById('maint-tab-other').classList.remove('active');
        loadMaintenanceLog();
    });
    document.getElementById('maint-tab-other').addEventListener('click', () => {
        if (maintSubTab === 'other') return;
        maintSubTab = 'other';
        document.getElementById('maint-tab-other').classList.add('active');
        document.getElementById('maint-tab-heater').classList.remove('active');
        loadMaintenanceLog();
    });
    document.getElementById('maint-date-from')?.addEventListener('change', () => { if (_maintItems) _renderMaintFiltered(); });
    document.getElementById('maint-date-to')?.addEventListener('change', () => { if (_maintItems) _renderMaintFiltered(); });

    // ---- Date change → re-fetch chips + reload ----
    document.getElementById('search-date-from').addEventListener('change', () => {
        loadTechChips().then(() => loadSearchLog());
    });
    document.getElementById('search-date-to').addEventListener('change', () => {
        loadTechChips().then(() => loadSearchLog());
    });

    // ---- Search filter dropdowns ----
    document.getElementById('search-filter-colour').addEventListener('change', loadSearchLog);
    document.getElementById('search-filter-lot').addEventListener('change', loadSearchLog);
    document.getElementById('search-filter-grade').addEventListener('change', loadSearchLog);



    // ---- Task Records: date change ----
    document.getElementById('tasks-date-from').addEventListener('change', loadTaskRecords);
    document.getElementById('tasks-date-to').addEventListener('change', loadTaskRecords);

    // ---- Excel Sync (shared helper) ----
    // ---- Trash / delete mode ----
    function toggleDeleteMode(reloadFn) {
        _deleteMode = !_deleteMode;
        _selectedForDelete.clear();
        _updateDeleteCount();
        // Re-style trash buttons
        document.querySelectorAll('.log-trash-btn').forEach(btn => {
            btn.classList.toggle('btn-danger', _deleteMode);
            btn.classList.toggle('btn-outline', !_deleteMode);
        });
        reloadFn();
    }

    async function confirmDelete(reloadFn) {
        if (_selectedForDelete.size === 0) return;
        if (!confirm(`Delete ${_selectedForDelete.size} selected record(s)?`)) return;
        for (const key of _selectedForDelete) {
            const type = key.startsWith('u') ? 'unrepairable' : 'repair';
            const id = key.slice(1);
            try {
                if (type === 'unrepairable') await API.deleteUnrepairable(id);
                else await API.deleteRepair(id);
            } catch {}
        }
        _selectedForDelete.clear();
        _deleteMode = false;
        document.querySelectorAll('.log-trash-btn').forEach(btn => {
            btn.classList.remove('btn-danger');
            btn.classList.add('btn-outline');
        });
        _updateDeleteCount();
        reloadFn();
        App.showToast('Records deleted.');
    }

    document.getElementById('search-trash-btn').addEventListener('click', () => toggleDeleteMode(loadSearchLog));
    document.getElementById('search-delete-confirm-btn').addEventListener('click', () => confirmDelete(loadSearchLog));

    // ---- Comm Log embed ----
    let _commMessages = null;
    let _commLastReadAt = null;
    const _commCurrentOp = getMyOperator() || ((shift ? (shift.operators || []).filter(o => !o.clock_out) : [])[0] || {}).operator || '';

    function _commFmtTime(ts) {
        if (!ts) return '';
        try {
            const p = ts.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
            if (!p) return ts;
            const dt = new Date(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]);
            return dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
        } catch { return ts; }
    }

    function _commRenderMsg(m) {
        const firstName = m.posted_by ? m.posted_by.split('(')[0].trim().split(' ')[0] : '?';
        const canDelete = m.posted_by === _commCurrentOp;
        return `<div class="card" style="padding:12px;margin-bottom:8px">
            <div class="flex justify-between items-center" style="margin-bottom:4px">
                <span style="font-weight:700;font-size:14px">${firstName}</span>
                <span style="font-size:11px;color:var(--text-muted)">${_commFmtTime(m.posted_at)}</span>
            </div>
            <div style="font-size:15px;line-height:1.4">${m.message.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</div>
            ${canDelete ? `<button class="btn btn-sm comm-embed-del" data-id="${m.id}" style="padding:2px 6px;font-size:11px;opacity:0.4;margin-top:4px">delete</button>` : ''}
        </div>`;
    }

    function _commRenderFiltered(query) {
        const container = document.getElementById('comm-log-embed');
        if (!_commMessages) return;

        const dateFrom = document.getElementById('comm-date-from')?.value || '';
        const dateTo = document.getElementById('comm-date-to')?.value || '';
        const q = (query || '').toLowerCase();

        let filtered = _commMessages;
        // Filter by date range
        if (dateFrom || dateTo) {
            filtered = filtered.filter(m => {
                const d = (m.posted_at || '').slice(0, 10);
                if (dateFrom && d < dateFrom) return false;
                if (dateTo && d > dateTo) return false;
                return true;
            });
        }
        // Filter by search query
        if (q) {
            filtered = filtered.filter(m =>
                (m.message || '').toLowerCase().includes(q) ||
                (m.posted_by || '').toLowerCase().includes(q)
            );
        }

        const newMsgs = [];
        const oldMsgs = [];
        filtered.forEach(m => {
            if (_commLastReadAt && m.posted_at > _commLastReadAt) newMsgs.push(m);
            else oldMsgs.push(m);
        });

        let html = `<div style="padding:0 0 12px">
            <textarea class="form-textarea" id="comm-embed-msg" placeholder="Write a message..." rows="2" style="margin-bottom:8px"></textarea>
            <button class="btn btn-primary btn-block" id="comm-embed-post">Post Message</button>
        </div>`;

        if (q && filtered.length === 0) {
            html += `<p class="text-muted text-center" style="margin-top:24px">No messages matching "${q}"</p>`;
        } else {
            if (newMsgs.length > 0) {
                html += `<div style="text-align:center;font-size:12px;color:var(--danger);font-weight:700;margin:12px 0;text-transform:uppercase;letter-spacing:1px">${newMsgs.length} new since your last visit</div>`;
                html += newMsgs.map(_commRenderMsg).join('');
            }
            if (oldMsgs.length > 0) {
                if (newMsgs.length > 0) html += `<div style="text-align:center;font-size:11px;color:var(--text-muted);margin:12px 0;text-transform:uppercase;letter-spacing:1px">Previously read</div>`;
                html += oldMsgs.map(_commRenderMsg).join('');
            }
            if (filtered.length === 0) {
                html += `<p class="text-muted text-center" style="margin-top:24px">No messages yet.</p>`;
            }
        }

        container.innerHTML = html;

        document.getElementById('comm-embed-post').addEventListener('click', async () => {
            const msg = document.getElementById('comm-embed-msg').value.trim();
            if (!msg) { App.showToast('Type a message first'); return; }
            const btn = document.getElementById('comm-embed-post');
            btn.disabled = true; btn.textContent = 'Posting...';
            try {
                await API.createCommLog({ message: msg, posted_by: _commCurrentOp || 'Unknown', shift_id: shift ? shift.id : null });
                loadCommLogEmbed();
            } catch (e) {
                App.showToast('Error: ' + e.message);
                btn.disabled = false; btn.textContent = 'Post Message';
            }
        });

        container.querySelectorAll('.comm-embed-del').forEach(btn => {
            btn.addEventListener('click', async () => {
                try {
                    await API.deleteCommLog(btn.dataset.id);
                    loadCommLogEmbed();
                } catch (e) { App.showToast('Error: ' + e.message); }
            });
        });
    }

    async function loadCommLogEmbed() {
        const container = document.getElementById('comm-log-embed');
        container.innerHTML = '<div class="spinner"></div>';

        if (_commCurrentOp) {
            try { await API.commLogMarkRead(_commCurrentOp); } catch {}
        }

        try { _commMessages = await API.listCommLog(500); } catch { _commMessages = []; }

        if (_commCurrentOp) {
            const lsKey = 'commLog_lastRead_' + _commCurrentOp;
            _commLastReadAt = localStorage.getItem(lsKey);
            localStorage.setItem(lsKey, new Date().toISOString().replace('T', ' ').slice(0, 19));
        }

        const searchInput = document.getElementById('comm-search-input');
        _commRenderFiltered(searchInput ? searchInput.value.trim() : '');
    }

    // Wire search + date inputs for comm log
    const commSearchInput = document.getElementById('comm-search-input');
    const _commRefilter = () => {
        if (_commMessages) _commRenderFiltered(commSearchInput ? commSearchInput.value.trim() : '');
    };
    if (commSearchInput) {
        let _commSearchTimer = null;
        commSearchInput.addEventListener('input', () => {
            clearTimeout(_commSearchTimer);
            _commSearchTimer = setTimeout(_commRefilter, 200);
        });
    }
    document.getElementById('comm-date-from')?.addEventListener('change', _commRefilter);
    document.getElementById('comm-date-to')?.addEventListener('change', _commRefilter);

    // ---- Comm Log tab unread badge ----
    const commTabBadge = document.getElementById('comm-tab-badge');
    if (commTabBadge) {
        const currentOp = getMyOperator() || ((shift ? (shift.operators || []).filter(o => !o.clock_out) : [])[0] || {}).operator || '';
        if (currentOp) {
            try {
                const { unread } = await API.commLogUnreadCount(currentOp);
                if (unread > 0) {
                    commTabBadge.textContent = unread;
                    commTabBadge.classList.remove('hidden');
                }
            } catch {}
        }
    }

    // ---- Initial load ----
    if (mode === 'search') {
        loadTechChips().then(() => loadSearchLog());
    }
});

// Unrepairable log view
Router.register('/log/unrepairable', async (root) => {
    root.innerHTML = `
        <h2 class="mb-12">Unrepairable Log</h2>
        <button class="btn btn-sm btn-outline mb-12" onclick="location.hash='#/log'">&larr; Back to Repairs</button>
        <div id="unrep-log-list"><div class="spinner"></div></div>
    `;

    try {
        const items = await API.listUnrepairable();
        const list = document.getElementById('unrep-log-list');
        if (items.length === 0) {
            list.innerHTML = '<p class="text-muted text-center mt-16">No unrepairable slabs logged.</p>';
            return;
        }
        list.innerHTML = items.map(u => `
            <div class="log-item" data-id="${u.id}">
                <div class="log-item-info">
                    <div class="log-item-title">Lot ${u.lot_number || '?'} / Slab ${u.slab_number || '?'}</div>
                    <div class="log-item-sub">${u.colour || ''} &mdash; ${u.date} &mdash; ${u.assessed_by || ''}</div>
                </div>
                <span class="log-item-badge" style="background:var(--danger)">${u.reason}</span>
            </div>
        `).join('');
    } catch (e) {
        document.getElementById('unrep-log-list').innerHTML = `<div class="alert alert-danger">${e.message}</div>`;
    }
});


async function showRepairDetail(id) {
    let repair;
    try {
        repair = await API.getRepair(id);
    } catch (e) {
        App.showToast('Error: ' + e.message);
        return;
    }

    let locations = '';
    let locationMarkers = [];
    let trialHtml = '';
    try {
        const locs = JSON.parse(repair.defect_locations);
        locationMarkers = locs;
        locations = locs.length + ' marked';

        // Build trial data display if any markers have trial info
        const trialMarkers = locs.filter(m => m.trial);
        if (trialMarkers.length > 0) {
            const defectCodes = [repair.defect_type_1, repair.defect_type_2, repair.defect_type_3];
            const defectColours = ['#e74c3c', '#3498db', '#27ae60'];
            trialHtml = `
                <div style="margin-top:12px;border-top:1px solid var(--border);padding-top:8px">
                    <h4 style="margin:0 0 8px;font-size:13px;color:var(--primary)">Trial Data</h4>
                    ${locs.map((m, i) => {
                        if (!m.trial) return '';
                        const t = m.trial;
                        const typeIdx = m.defect_type - 1;
                        const code = defectCodes[typeIdx] || 'D' + m.defect_type;
                        const colour = defectColours[typeIdx] || '#888';
                        const fields = [];
                        if (t.size_w && t.size_h) fields.push(`Size: ${t.size_w}\u00D7${t.size_h}mm`);
                        if (t.rammer_time) fields.push(`Rammer: ${t.rammer_time}s`);
                        if (t.heater) fields.push(`Heater: ${t.heater}${t.panel ? ' P' + t.panel : ''}`);
                        if (t.zone) fields.push(`Zone: ${t.zone}`);
                        if (t.temperature) fields.push(`Temp: ${t.temperature}\u00B0`);
                        if (t.cook_time) fields.push(`Cook: ${t.cook_time}min`);
                        if (fields.length === 0) return '';
                        return `<div style="font-size:12px;padding:4px 0;display:flex;gap:6px;align-items:baseline">
                            <span style="background:${colour};color:#fff;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;font-size:10px;flex-shrink:0">${i + 1}</span>
                            <span style="font-weight:600;min-width:24px">${code}</span>
                            <span style="color:var(--text-muted)">${fields.join(' \u00B7 ')}</span>
                        </div>`;
                    }).join('')}
                </div>
            `;
        }
    } catch { locations = 'None'; }

    let editLogHtml = '';
    try {
        const edits = await API.getEditLog('repairs', id);
        if (edits.length > 0) {
            editLogHtml = `
                <div class="edit-history">
                    <h4 style="margin:12px 0 6px">Edit History</h4>
                    ${edits.map(e => `
                        <div class="edit-entry">
                            <span class="edit-field">${e.field_name}</span>:
                            <span class="edit-old">${e.old_value || '(empty)'}</span> &rarr;
                            <span class="edit-new">${e.new_value}</span>
                            <div class="text-muted" style="font-size:11px">${e.edited_at} by ${e.edited_by || '?'}${e.reason ? ' — ' + e.reason : ''}</div>
                        </div>
                    `).join('')}
                </div>
            `;
        }
    } catch {}

    App.showModal(`Repair #${repair.id}`, `
        <table style="width:100%;font-size:14px">
            <tr><td class="text-muted">Date</td><td>${repair.repair_date}</td></tr>
            <tr><td class="text-muted">Line</td><td>${repair.line || '-'}</td></tr>
            <tr><td class="text-muted">Lot / Slab</td><td>${repair.lot_number || '-'} / ${repair.slab_number || '-'}</td></tr>
            <tr><td class="text-muted">Colour</td><td>${repair.colour || '-'}</td></tr>
            <tr><td class="text-muted">Thickness</td><td>${repair.thickness_mm ? repair.thickness_mm + ' mm' : '-'}</td></tr>
            <tr><td class="text-muted">Date Sent</td><td>${repair.date_sent_to_repair || '-'}</td></tr>
            <tr><td class="text-muted">Defects</td><td>${repair.num_defects} (${repair.num_missed_defects} missed)</td></tr>
            <tr><td class="text-muted">Type 1</td><td>${repair.defect_type_1 || '-'}</td></tr>
            <tr><td class="text-muted">Type 2</td><td>${repair.defect_type_2 || '-'}</td></tr>
            <tr><td class="text-muted">Type 3</td><td>${repair.defect_type_3 || '-'}</td></tr>
            <tr><td class="text-muted">Locations</td><td>${locations}</td></tr>
            <tr><td class="text-muted">Operator</td><td>${repair.operator || '-'}</td></tr>
            <tr><td class="text-muted">Remarks</td><td>${repair.remarks || '-'}</td></tr>
            <tr><td class="text-muted">Grade</td><td>${repair.grade ? `<span class="grade-badge grade-${_gradeClass(repair.grade)}">${repair.grade}</span>` : '-'}</td></tr>
            <tr><td class="text-muted">OFD Type</td><td>${repair.ofd_type || '-'}</td></tr>
            <tr><td class="text-muted">Double Repair</td><td>${repair.is_double_repair ? 'Yes' : 'No'}</td></tr>
            <tr><td class="text-muted">Barcode</td><td style="font-size:12px">${repair.barcode_raw || '-'}</td></tr>
        </table>
        <div id="detail-slab-grid" style="width:100%;max-width:800px;margin:12px auto"></div>
        ${trialHtml}
        ${editLogHtml}
        <div class="flex gap-8 mt-12">
            <a href="#/repair/${repair.id}/edit" class="btn btn-primary" style="flex:1" id="modal-edit-repair-btn">Edit Repair</a>
            <button class="btn btn-danger" id="modal-delete-repair-btn" style="flex-shrink:0">Delete</button>
        </div>
    `);

    // Render slab diagram (always show — with markers if available)
    const gridContainer = document.getElementById('detail-slab-grid');
    if (gridContainer) {
        const detailDefectTypes = [
            { key: 1, code: repair.defect_type_1 || 'D1', colour: '#e74c3c' },
            { key: 2, code: repair.defect_type_2 || 'D2', colour: '#3498db' },
            { key: 3, code: repair.defect_type_3 || 'D3', colour: '#27ae60' },
            { key: 0, code: 'DNR', colour: '#000000', isX: true },
        ];
        const grid = new SlabGrid(gridContainer, () => {}, detailDefectTypes);
        grid.setSlabImage(slabImageUrl(repair.colour));
        if (repair.slab_flipped) grid.flip();
        if (locationMarkers.length > 0) grid.setMarkers(locationMarkers);
        grid.canvas.style.pointerEvents = 'none';
    }

    document.getElementById('modal-edit-repair-btn').addEventListener('click', (e) => {
        e.preventDefault();
        history.back(); // close modal via popstate
        setTimeout(() => { location.hash = `/repair/${repair.id}/edit`; }, 50);
    });

    document.getElementById('modal-delete-repair-btn').addEventListener('click', async () => {
        if (!confirm('Delete this repair? This cannot be undone.')) return;
        try {
            await API.deleteRepair(id);
            history.back(); // close modal via popstate
            App.showToast('Repair deleted');
            // Reload log if we're on the log page
            setTimeout(() => {
                const shiftList = document.getElementById('shift-log-list');
                const searchList = document.getElementById('search-log-list');
                if (shiftList) shiftList.dispatchEvent(new CustomEvent('repair-deleted'));
                if (searchList) searchList.dispatchEvent(new CustomEvent('repair-deleted'));
            }, 60);
        } catch (e) {
            App.showToast('Delete failed: ' + e.message);
        }
    });
}


async function showUnrepairableDetail(id) {
    let items;
    try {
        items = await API.listUnrepairable();
    } catch (e) {
        App.showToast('Error: ' + e.message);
        return;
    }
    const item = items.find(u => String(u.id) === String(id));
    if (!item) {
        App.showToast('Unrepairable slab not found');
        return;
    }

    App.showModal(`Unrepairable #${item.id}`, `
        <table style="width:100%;font-size:14px">
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Date</td><td style="padding:4px 0">${item.date || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Line</td><td style="padding:4px 0">${item.line || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Lot / Slab</td><td style="padding:4px 0">${item.lot_number || '-'} / ${item.slab_number || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Colour</td><td style="padding:4px 0">${item.colour || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Reason</td><td style="padding:4px 0">${item.reason || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Other</td><td style="padding:4px 0">${item.reason_other || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Assessed By</td><td style="padding:4px 0">${item.assessed_by || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Barcode</td><td style="padding:4px 0;font-size:12px">${item.barcode_raw || '-'}</td></tr>
            <tr><td class="text-muted" style="padding:4px 8px 4px 0">Grade</td><td style="padding:4px 0"><span class="grade-badge grade-blue">Unrepairable</span></td></tr>
        </table>
        <div class="flex gap-8 mt-12">
            <button class="btn btn-danger" id="modal-delete-unrep-btn" style="flex:1">Delete</button>
        </div>
    `);

    document.getElementById('modal-delete-unrep-btn').addEventListener('click', async () => {
        if (!confirm('Delete this unrepairable slab? This cannot be undone.')) return;
        try {
            await API.deleteUnrepairable(id);
            history.back();
            App.showToast('Unrepairable slab deleted');
            setTimeout(() => {
                const shiftList = document.getElementById('shift-log-list');
                const searchList = document.getElementById('search-log-list');
                if (shiftList) shiftList.dispatchEvent(new CustomEvent('repair-deleted'));
                if (searchList) searchList.dispatchEvent(new CustomEvent('repair-deleted'));
            }, 60);
        } catch (e) {
            App.showToast('Delete failed: ' + e.message);
        }
    });
}


// =============================================
// TASKS: Duty Checklist + Crane Inspection
// =============================================

const DUTY_ITEMS = [
    { section: 'Workstation', items: [
        { label: 'Countertop clean, acetone bottle filled 75%' },
        { label: 'All door panels attached to bottom frame' },
        { label: 'Cell, radio, dremel in working order' },
        { label: 'Heaters placed neatly and organized' },
    ]},
    { section: 'Zone & Equipment', items: [
        { label: 'Panel zone temp below 270\u00B0' },
        { label: 'Full repaired bundles craned into yellow frames' },
        { label: '24-hour zone clean, organized, swept' },
        { label: 'Dunnage available on both sides' },
        { label: 'Hammer oiled' },
        { label: 'Bundles verified' },
        { label: 'Crane inspection completed during previous shift', isCraneRef: true },
    ]},
];

const CRANE_ITEMS = [
    { section: 'Hoist', items: [
        { label: 'Hi/low speed control working' },
        { label: 'Upper/lower limit switches working' },
        { label: 'Load cables — no wear or damage' },
        { label: 'Safety latch on hook intact' },
        { label: 'Hook rotates properly' },
        { label: 'Trolley block — no damage' },
    ]},
    { section: 'Trolley & Bridge', items: [
        { label: 'Trolley hi/low speed working' },
        { label: 'Bridge travel operating properly' },
        { label: 'Bridge hi/low speed working' },
    ]},
    { section: 'Pendant & Attachments', items: [
        { label: 'Warning horn working' },
        { label: 'Pendant in good condition' },
        { label: 'Emergency stop working' },
        { label: 'Sling/chain — no damage' },
        { label: 'Spreader — no damage' },
        { label: 'Gripper — no damage', allowNA: true },
    ]},
];

function _taskStorageKey(shiftId) {
    return 'shiftTasks_' + shiftId;
}

function _saveTaskData(shiftId, key, value) {
    const data = JSON.parse(localStorage.getItem(_taskStorageKey(shiftId)) || '{}');
    data[key] = value;
    localStorage.setItem(_taskStorageKey(shiftId), JSON.stringify(data));
}

function _getTaskData(shiftId, key) {
    const data = JSON.parse(localStorage.getItem(_taskStorageKey(shiftId)) || '{}');
    return data[key];
}

function renderTaskChecklist(root, { title, taskKey, items, shiftId, onComplete, serverAnswers, serverComments, craneLastInfo }) {
    // Flatten all items with section info
    const flat = [];
    items.forEach(sec => sec.items.forEach(item => {
        const obj = typeof item === 'string' ? { label: item } : item;
        flat.push({ section: sec.section, label: obj.label, allowNA: obj.allowNA || false, isCraneRef: obj.isCraneRef || false });
    }));

    // Load saved answers — prefer server data over localStorage
    const localAnswers = _getTaskData(shiftId, taskKey + '_answers') || {};
    const saved = serverAnswers || localAnswers;
    if (serverAnswers) {
        _saveTaskData(shiftId, taskKey + '_answers', serverAnswers);
        if (serverComments) _saveTaskData(shiftId, taskKey + '_comments', serverComments);
    }
    const savedPhotos = _getTaskData(shiftId, taskKey + '_photos') || {};

    function render() {
        let currentSection = '';
        let itemsHtml = '';
        for (let i = 0; i < flat.length; i++) {
            const item = flat[i];
            if (item.section !== currentSection) {
                currentSection = item.section;
                itemsHtml += `<div class="task-section-title">${currentSection}</div>`;
            }
            const ans = saved[i] || '';
            const craneHint = item.isCraneRef && craneLastInfo ? `<div style="font-size:11px;color:var(--text-muted);margin-top:2px">${craneLastInfo}</div>` : '';
            itemsHtml += `
                <div class="task-item" data-idx="${i}">
                    <span class="task-item-label">${item.label}${craneHint}</span>
                    <div class="task-toggle-group">
                        <button class="task-toggle-btn yes ${ans === 'yes' ? 'selected' : ''}" data-ans="yes">\u2713</button>
                        <button class="task-toggle-btn no ${ans === 'no' ? 'selected' : ''}" data-ans="no">\u2717</button>
                        ${item.allowNA ? `<button class="task-toggle-btn na ${ans === 'na' ? 'selected' : ''}" data-ans="na">N/A</button>` : ''}
                    </div>
                </div>
                ${ans === 'no' ? `<div class="task-photo-row">
                    <button class="task-photo-btn ${savedPhotos[i] ? 'has-photo' : ''}" data-photo-idx="${i}">
                        ${savedPhotos[i] ? 'Photo added' : '+ Add photo'}
                    </button>
                </div>` : ''}
            `;
        }

        // Check if all items answered
        let allAnswered = true;
        for (let i = 0; i < flat.length; i++) {
            if (!saved[i]) { allAnswered = false; break; }
        }

        root.innerHTML = `
            <div class="task-page">
                <div class="task-page-title">${title}</div>
                <div style="padding:0 0 8px;flex-shrink:0">
                    <button class="btn btn-outline btn-block btn-sm" id="task-yes-all" style="font-size:13px">${taskKey === 'craneInspection' ? 'Yes to All (except gripper)' : 'Yes to All'}</button>
                </div>
                <div class="task-scroll-area" style="flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch">
                    ${itemsHtml}
                    <div style="margin-top:10px">
                        <label style="font-size:15px;font-weight:600;display:block;margin-bottom:4px">Comments / Concerns</label>
                        <textarea class="wizard-input" id="task-comments" style="font-size:14px;resize:none;height:60px">${_getTaskData(shiftId, taskKey + '_comments') || ''}</textarea>
                    </div>
                </div>
                <div style="display:flex;gap:8px;padding-top:8px;flex-shrink:0">
                    <button class="btn btn-outline" id="task-cancel" style="flex:1;padding:14px">Cancel</button>
                    <button class="btn btn-primary" id="task-next" style="flex:2;padding:14px;font-size:17px" ${!allAnswered ? 'disabled' : ''}>Complete</button>
                </div>
            </div>
        `;

        // "Yes to All" — set all items to 'yes' except allowNA items (Gripper)
        const yesAllBtn = document.getElementById('task-yes-all');
        if (yesAllBtn) {
            yesAllBtn.addEventListener('click', () => {
                for (let i = 0; i < flat.length; i++) {
                    if (!flat[i].allowNA) {
                        saved[i] = 'yes';
                    }
                }
                _saveTaskData(shiftId, taskKey + '_answers', saved);
                render();
            });
        }

        // Wire toggle buttons
        const scrollContainer = root.querySelector('.task-scroll-area');
        root.querySelectorAll('.task-toggle-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const row = btn.closest('.task-item');
                const idx = parseInt(row.dataset.idx);
                saved[idx] = btn.dataset.ans;
                _saveTaskData(shiftId, taskKey + '_answers', saved);
                const scrollTop = scrollContainer ? scrollContainer.scrollTop : 0;
                render();
                const sc = root.querySelector('.task-scroll-area');
                if (sc) sc.scrollTop = scrollTop;
            });
        });

        // Wire photo buttons — just mark as noted, no actual image storage to avoid memory issues
        root.querySelectorAll('.task-photo-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const idx = btn.dataset.photoIdx;
                if (savedPhotos[idx]) {
                    // Already has photo — toggle off
                    delete savedPhotos[idx];
                    _saveTaskData(shiftId, taskKey + '_photos', savedPhotos);
                    const st = scrollContainer ? scrollContainer.scrollTop : 0;
                    render();
                    const sc2 = root.querySelector('.task-scroll-area');
                    if (sc2) sc2.scrollTop = st;
                    return;
                }
                const inp = document.createElement('input');
                inp.type = 'file';
                inp.accept = 'image/*';
                inp.capture = 'environment';
                inp.onchange = (e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    // Just mark that a photo was taken — don't store full image data
                    savedPhotos[idx] = 'captured';
                    _saveTaskData(shiftId, taskKey + '_photos', savedPhotos);
                    const st2 = scrollContainer ? scrollContainer.scrollTop : 0;
                    render();
                    const sc3 = root.querySelector('.task-scroll-area');
                    if (sc3) sc3.scrollTop = st2;
                };
                inp.click();
            });
        });

        // Wire nav buttons
        document.getElementById('task-cancel').addEventListener('click', () => Router.navigate('/'));

        document.getElementById('task-next').addEventListener('click', async () => {
            // Save comments
            const commentsEl = document.getElementById('task-comments');
            if (commentsEl) {
                _saveTaskData(shiftId, taskKey + '_comments', commentsEl.value.trim());
            }
            // Mark complete locally
            _saveTaskData(shiftId, taskKey, true);

            // POST to server — include all active operators
            const comments = _getTaskData(shiftId, taskKey + '_comments') || '';
            const shift = AppState.get('activeShift');
            const activeOps = shift && shift.operators ? shift.operators.filter(o => !o.clock_out) : [];
            const operator = activeOps.map(o => o.operator).join(', ') || 'Unknown';
            try {
                await API.createTaskRecord({
                    shift_id: shiftId,
                    operator: operator,
                    date: todayStr(),
                    task_type: taskKey,
                    answers: JSON.stringify(saved),
                    comments: comments,
                });
            } catch (e) {
                console.error('Failed to save task record:', e);
            }

            if (onComplete) onComplete();
            Router.navigate('/');
        });
    }

    render();
}

Router.register('/task/duties', async (root) => {
    const shift = AppState.get('activeShift');
    if (!shift || !shift.is_active) { Router.navigate('/'); return; }
    // Load existing server record for this shift
    let serverAnswers = null, serverComments = '';
    try {
        const recs = await API.listTaskRecords({ shift_id: shift.id, task_type: 'dutyChecklist' });
        if (recs.length > 0) {
            const rec = recs[0];
            serverAnswers = typeof rec.answers === 'string' ? JSON.parse(rec.answers) : rec.answers;
            serverComments = rec.comments || '';
        }
    } catch {}
    // Fetch last crane inspection for the hint
    let craneLastInfo = '';
    try {
        const craneRecs = await API.listTaskRecords({ task_type: 'craneInspection' });
        if (craneRecs.length > 0) {
            const last = craneRecs[0]; // most recent (ordered DESC)
            let timeStr = last.date;
            if (last.created_at) {
                try {
                    // Server stores local time — manually parse to avoid UTC interpretation
                    const p = last.created_at.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
                    if (p) {
                        const dt = new Date(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]);
                        timeStr = dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
                    }
                } catch { /* keep date fallback */ }
            }
            craneLastInfo = `Last inspected by ${last.operator} on ${timeStr}`;
        }
    } catch {}
    renderTaskChecklist(root, {
        title: 'Duty Checklist',
        taskKey: 'dutyChecklist',
        items: DUTY_ITEMS,
        shiftId: shift.id,
        serverAnswers,
        serverComments,
        craneLastInfo,
    });
});

Router.register('/task/crane', async (root) => {
    const shift = AppState.get('activeShift');
    if (!shift || !shift.is_active) { Router.navigate('/'); return; }
    let serverAnswers = null, serverComments = '';
    try {
        const recs = await API.listTaskRecords({ shift_id: shift.id, task_type: 'craneInspection' });
        if (recs.length > 0) {
            const rec = recs[0];
            serverAnswers = typeof rec.answers === 'string' ? JSON.parse(rec.answers) : rec.answers;
            serverComments = rec.comments || '';
        }
    } catch {}
    renderTaskChecklist(root, {
        title: 'Crane Inspection',
        taskKey: 'craneInspection',
        items: CRANE_ITEMS,
        shiftId: shift.id,
        serverAnswers,
        serverComments,
    });
});

// =============================================
// SCREEN: COMMUNICATION LOG
// =============================================
Router.register('/comm-log', async (root) => {
    const shift = AppState.get('activeShift');
    const currentOp = getMyOperator() || ((shift ? (shift.operators || []).filter(o => !o.clock_out) : [])[0] || {}).operator || '';

    root.innerHTML = '<div class="spinner"></div>';

    // Mark as read for current operator
    if (currentOp) {
        try { await API.commLogMarkRead(currentOp); } catch {}
    }

    let messages = [];
    try { messages = await API.listCommLog(100); } catch {}

    // Determine "new since last read" boundary
    let lastReadAt = null;
    if (currentOp) {
        // We just marked as read, so find the second-to-last read time
        // Instead, check localStorage for the previous read timestamp
        const lsKey = 'commLog_lastRead_' + currentOp;
        lastReadAt = localStorage.getItem(lsKey);
        // Update localStorage to now
        localStorage.setItem(lsKey, new Date().toISOString().replace('T', ' ').slice(0, 19));
    }

    function formatTime(ts) {
        if (!ts) return '';
        try {
            const p = ts.match(/(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})/);
            if (!p) return ts;
            const dt = new Date(+p[1], +p[2] - 1, +p[3], +p[4], +p[5]);
            return dt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
        } catch { return ts; }
    }

    function getInitials(name) {
        if (!name) return '?';
        if (name.includes('(')) return name.split('(')[1].split(')')[0];
        return name.split(' ').map(w => w[0]).join('').toUpperCase();
    }

    // Split messages into new and old
    const newMsgs = [];
    const oldMsgs = [];
    messages.forEach(m => {
        if (lastReadAt && m.posted_at > lastReadAt) {
            newMsgs.push(m);
        } else {
            oldMsgs.push(m);
        }
    });

    function renderMsg(m) {
        const initials = getInitials(m.posted_by);
        const firstName = m.posted_by ? m.posted_by.split('(')[0].trim().split(' ')[0] : '?';
        const canDelete = m.posted_by === currentOp;
        return `<div class="card" style="padding:12px;margin-bottom:8px">
            <div class="flex justify-between items-center" style="margin-bottom:4px">
                <span style="font-weight:700;font-size:14px">${firstName}</span>
                <span style="font-size:11px;color:var(--text-muted)">${formatTime(m.posted_at)}</span>
            </div>
            <div style="font-size:15px;line-height:1.4">${m.message.replace(/</g, '&lt;').replace(/\n/g, '<br>')}</div>
            ${canDelete ? `<button class="btn btn-sm comm-del-btn" data-id="${m.id}" style="padding:2px 6px;font-size:11px;opacity:0.4;margin-top:4px">delete</button>` : ''}
        </div>`;
    }

    let html = `
        <div class="flex justify-between items-center mb-12">
            <h2 style="margin:0">Comm Log</h2>
            <a href="#/" class="btn btn-sm btn-outline">Back</a>
        </div>
        <div class="card" style="padding:12px;margin-bottom:12px">
            <textarea class="form-textarea" id="comm-new-msg" placeholder="Write a message for the team..." rows="2" style="margin-bottom:8px"></textarea>
            <button class="btn btn-primary btn-block" id="comm-post-btn">Post Message</button>
        </div>
    `;

    if (newMsgs.length > 0) {
        html += `<div style="text-align:center;font-size:12px;color:var(--danger);font-weight:700;margin:12px 0;text-transform:uppercase;letter-spacing:1px">
            ${newMsgs.length} new since your last visit
        </div>`;
        html += newMsgs.map(renderMsg).join('');
    }

    if (oldMsgs.length > 0) {
        if (newMsgs.length > 0) {
            html += `<div style="text-align:center;font-size:11px;color:var(--text-muted);margin:12px 0;text-transform:uppercase;letter-spacing:1px">Previously read</div>`;
        }
        html += oldMsgs.map(renderMsg).join('');
    }

    if (messages.length === 0) {
        html += `<p class="text-muted text-center" style="margin-top:24px">No messages yet. Be the first to post!</p>`;
    }

    root.innerHTML = html;

    // Post new message
    const postBtn = document.getElementById('comm-post-btn');
    const msgInput = document.getElementById('comm-new-msg');
    postBtn.addEventListener('click', async () => {
        const msg = msgInput.value.trim();
        if (!msg) { App.showToast('Type a message first'); return; }
        postBtn.disabled = true;
        postBtn.textContent = 'Posting...';
        try {
            await API.createCommLog({
                message: msg,
                posted_by: currentOp || 'Unknown',
                shift_id: shift ? shift.id : null,
            });
            Router._resolve(); // refresh
        } catch (e) {
            App.showToast('Error: ' + e.message);
            postBtn.disabled = false;
            postBtn.textContent = 'Post Message';
        }
    });

    // Delete buttons
    root.querySelectorAll('.comm-del-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            try {
                await API.deleteCommLog(btn.dataset.id);
                btn.closest('.card').remove();
            } catch (e) { App.showToast('Error: ' + e.message); }
        });
    });
});

// =============================================
// SCREEN: SETTINGS
// =============================================
// Keep old dashboard route working
Router.register('/dashboard', () => { Router.navigate('/settings'); });

Router.register('/settings', async (root) => {
    root.innerHTML = '<div class="spinner"></div>';

    // Get current user for theme preference
    const shift = AppState.get('activeShift');
    const currentUser = getMyOperator() || (shift && shift.operators ? shift.operators.filter(o => !o.clock_out).map(o => o.operator)[0] : null);
    const themeKey = currentUser ? 'theme_' + currentUser : 'theme_default';
    const currentTheme = localStorage.getItem(themeKey) || 'light';

    root.innerHTML = `
        <h2 class="mb-12">Settings</h2>

        <div class="card">
            <h3 class="card-title">Appearance</h3>
            <div class="flex gap-8">
                <button class="btn btn-block theme-toggle-btn ${currentTheme === 'light' ? 'btn-primary' : 'btn-outline'}" id="theme-light">Light</button>
                <button class="btn btn-block theme-toggle-btn ${currentTheme === 'dark' ? 'btn-primary' : 'btn-outline'}" id="theme-dark">Dark</button>
            </div>
        </div>

        <div class="card mt-12">
            <h3 class="card-title">Database Backup</h3>
            <div id="backup-status" class="mb-8">
                <p class="text-muted" style="font-size:13px">Loading backup status...</p>
            </div>
            <button class="btn btn-outline btn-block mb-8" id="backup-btn">Create Backup Now</button>
            <p class="text-muted" style="font-size:11px">Backups are created automatically on logout. Max 8 kept.</p>
        </div>

        <div class="card mt-12">
            <div class="flex justify-between items-center mb-8">
                <h3 class="card-title" style="margin-bottom:0">Technicians</h3>
                <button class="btn btn-sm btn-outline" id="edit-techs-btn">Edit</button>
            </div>
            <div id="operator-roster-list"><div class="spinner"></div></div>
            <div id="operator-edit-area" class="hidden mt-8">
                <div class="flex gap-8">
                    <input type="text" class="form-input" id="new-op-name" placeholder="Name" style="flex:1">
                    <input type="text" class="form-input" id="new-op-code" placeholder="Initials" style="width:70px">
                    <button class="btn btn-primary" id="add-operator-roster-btn">Add</button>
                </div>
            </div>
        </div>

        <div class="card mt-12">
            <div class="flex justify-between items-center mb-8">
                <h3 class="card-title" style="margin-bottom:0">Colours</h3>
                <button class="btn btn-sm btn-outline" id="edit-colours-btn">Edit</button>
            </div>
            <div id="colour-roster-list"><div class="spinner"></div></div>
            <div id="colour-edit-area" class="hidden mt-8">
                <div class="flex gap-8">
                    <input type="text" class="form-input" id="new-colour-name" placeholder="Colour name" style="flex:1">
                    <button class="btn btn-primary" id="add-colour-btn">Add</button>
                </div>
            </div>
        </div>

        <div class="card mt-12">
            <h3 class="card-title">Trial Mode</h3>
            <div class="flex justify-between items-center">
                <div>
                    <p style="font-size:13px;margin:0;color:var(--text-muted)">Adds extra fields per defect marker (size, heater, zone, temp, etc.)</p>
                </div>
                <label class="toggle-switch" style="flex-shrink:0;margin-left:12px">
                    <input type="checkbox" id="trial-mode-toggle" ${localStorage.getItem('trialMode') === 'on' ? 'checked' : ''}>
                    <span class="toggle-slider"></span>
                </label>
            </div>
        </div>

        <div class="card mt-12" id="excel-sync-card">
            <h3 class="card-title">Excel Sync</h3>
            <div id="excel-sync-status" class="mb-8">
                <p class="text-muted" style="font-size:13px">Loading sync status...</p>
            </div>
            <button class="btn btn-outline btn-block mb-8" id="sync-repair-log-btn" style="display:flex;align-items:center;justify-content:center;gap:6px">
                <svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V4zm-2.5 7.5L14 16h-2.5v4h-3v-4H6l4.5-4.5z" fill="#217346"/></svg>
                Sync Repair Log
            </button>
            <button class="btn btn-outline btn-block mb-8" id="sync-weekly-report-btn" style="display:flex;align-items:center;justify-content:center;gap:6px">
                <svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V4zm-2.5 7.5L14 16h-2.5v4h-3v-4H6l4.5-4.5z" fill="#217346"/></svg>
                Sync Weekly Report
            </button>
            <button class="btn btn-outline btn-block mb-8" id="sync-comm-log-btn" style="display:flex;align-items:center;justify-content:center;gap:6px">
                <svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V4zm-2.5 7.5L14 16h-2.5v4h-3v-4H6l4.5-4.5z" fill="#217346"/></svg>
                Sync Comm Log
            </button>
            <button class="btn btn-outline btn-block mb-8" id="sync-maint-btn" style="display:flex;align-items:center;justify-content:center;gap:6px">
                <svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z" fill="#217346"/></svg>
                Sync Maintenance Log
            </button>
            <button class="btn btn-outline btn-block mb-8" id="sync-settings-btn">Configure Column Mapping</button>
            <details style="margin-top:8px">
                <summary style="cursor:pointer;font-size:13px;color:var(--danger);font-weight:600">Reset &amp; Reimport from Excel</summary>
                <p style="font-size:11px;color:var(--text-muted);margin:8px 0">Wipes app data and reimports from Excel. Use for initial setup or to resync with a clean slate.</p>
                <div style="display:flex;flex-direction:column;gap:6px;margin-top:8px">
                    <button class="btn btn-outline btn-sm" id="reset-repairs-btn" style="color:var(--danger)">Reset Repair Log</button>
                    <button class="btn btn-outline btn-sm" id="reset-weekly-btn" style="color:var(--danger)">Reset Weekly Report</button>
                    <button class="btn btn-outline btn-sm" id="reset-comm-btn" style="color:var(--danger)">Reset Comm Log</button>
                    <button class="btn btn-outline btn-sm" id="reset-maint-btn" style="color:var(--danger)">Reset Maintenance Log</button>
                </div>
            </details>
        </div>

        <div class="card mt-12">
            <h3 class="card-title">Feedback</h3>
            <button class="btn btn-outline btn-block mb-8" id="report-bug-btn">Report a Bug</button>
            <button class="btn btn-outline btn-block" id="request-feature-btn">Request a Feature</button>
        </div>
    `;

    // Theme toggle
    document.getElementById('theme-light').addEventListener('click', () => {
        localStorage.setItem(themeKey, 'light');
        document.documentElement.setAttribute('data-theme', 'light');
        document.getElementById('theme-light').className = 'btn btn-block theme-toggle-btn btn-primary';
        document.getElementById('theme-dark').className = 'btn btn-block theme-toggle-btn btn-outline';
    });
    document.getElementById('theme-dark').addEventListener('click', () => {
        localStorage.setItem(themeKey, 'dark');
        document.documentElement.setAttribute('data-theme', 'dark');
        document.getElementById('theme-dark').className = 'btn btn-block theme-toggle-btn btn-primary';
        document.getElementById('theme-light').className = 'btn btn-block theme-toggle-btn btn-outline';
    });

    // Trial Mode toggle
    document.getElementById('trial-mode-toggle').addEventListener('change', (e) => {
        localStorage.setItem('trialMode', e.target.checked ? 'on' : 'off');
        App.showToast(e.target.checked ? 'Trial Mode enabled' : 'Trial Mode disabled');
    });

    async function loadBackupStatus() {
        const el = document.getElementById('backup-status');
        if (!el) return;
        try {
            const status = await API.getBackupStatus();
            if (status.last_backup) {
                el.innerHTML = `<p style="font-size:13px;margin:0">Last backup: <strong>${status.last_backup}</strong><br>Total backups: ${status.count}</p>`;
            } else {
                el.innerHTML = '<p class="text-muted" style="font-size:13px">No backups yet.</p>';
            }
        } catch {
            el.innerHTML = '<p class="text-muted" style="font-size:13px">Could not load backup status.</p>';
        }
    }
    loadBackupStatus();

    document.getElementById('backup-btn').addEventListener('click', async () => {
        try {
            const result = await API.createBackup();
            App.showToast('Backup created.');
            loadBackupStatus();
        } catch (e) {
            App.showToast('Backup error: ' + e.message);
        }
    });

    // Technician roster management
    let editingTechs = false;
    async function loadOperatorRoster() {
        const list = document.getElementById('operator-roster-list');
        if (!list) return;
        try {
            const ops = await API.getOperators();
            if (ops.length === 0) {
                list.innerHTML = '<p class="text-muted" style="font-size:13px">No technicians added yet.</p>';
                return;
            }
            list.innerHTML = ops.map(op => `
                <div class="flex justify-between items-center" style="padding:6px 0;border-bottom:1px solid var(--border)">
                    <span>${op.name} <span class="text-muted">(${op.short_code})</span></span>
                    ${editingTechs ? `<button class="btn btn-sm btn-danger remove-op-btn" data-id="${op.id}" data-name="${op.name}" style="padding:2px 8px;font-size:12px">&times;</button>` : ''}
                </div>
            `).join('');

            if (editingTechs) {
                list.querySelectorAll('.remove-op-btn').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        if (!confirm(`Remove ${btn.dataset.name}?`)) return;
                        try {
                            await API.deleteOperator(btn.dataset.id);
                            loadOperatorRoster();
                        } catch (e) {
                            App.showToast('Error: ' + e.message);
                        }
                    });
                });
            }
        } catch {
            list.innerHTML = '<p class="text-muted" style="font-size:13px">Could not load technicians.</p>';
        }
    }
    loadOperatorRoster();

    document.getElementById('edit-techs-btn').addEventListener('click', () => {
        editingTechs = !editingTechs;
        const editArea = document.getElementById('operator-edit-area');
        const editBtn = document.getElementById('edit-techs-btn');
        if (editingTechs) {
            editArea.classList.remove('hidden');
            editBtn.textContent = 'Done';
            editBtn.className = 'btn btn-sm btn-primary';
        } else {
            editArea.classList.add('hidden');
            editBtn.textContent = 'Edit';
            editBtn.className = 'btn btn-sm btn-outline';
        }
        loadOperatorRoster();
    });

    document.getElementById('add-operator-roster-btn').addEventListener('click', async () => {
        const name = document.getElementById('new-op-name').value.trim();
        const code = document.getElementById('new-op-code').value.trim();
        if (!name || !code) {
            App.showToast('Enter name and initials.');
            return;
        }
        try {
            await API.createOperator({ name, short_code: code });
            document.getElementById('new-op-name').value = '';
            document.getElementById('new-op-code').value = '';
            loadOperatorRoster();
            App.showToast('Technician added.');
        } catch (e) {
            App.showToast('Error: ' + e.message);
        }
    });

    // Colour roster management
    let editingColours = false;
    async function loadColourRoster() {
        const list = document.getElementById('colour-roster-list');
        if (!list) return;
        try {
            const res = await fetch('/api/colours');
            const colours = await res.json();
            if (colours.length === 0) {
                list.innerHTML = '<p class="text-muted" style="font-size:13px">No colours added yet.</p>';
                return;
            }
            list.innerHTML = colours.map(c => `
                <div class="flex justify-between items-center" style="padding:6px 0;border-bottom:1px solid var(--border)">
                    <span>${c}</span>
                    ${editingColours ? `<button class="btn btn-sm btn-danger remove-colour-btn" data-name="${c}" style="padding:2px 8px;font-size:12px">&times;</button>` : ''}
                </div>
            `).join('');

            if (editingColours) {
                list.querySelectorAll('.remove-colour-btn').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        if (!confirm(`Remove colour "${btn.dataset.name}"?`)) return;
                        try {
                            await fetch('/api/colours/' + encodeURIComponent(btn.dataset.name), { method: 'DELETE' });
                            loadColourRoster();
                        } catch (e) {
                            App.showToast('Error: ' + e.message);
                        }
                    });
                });
            }
        } catch {
            list.innerHTML = '<p class="text-muted" style="font-size:13px">Could not load colours.</p>';
        }
    }
    loadColourRoster();

    document.getElementById('edit-colours-btn').addEventListener('click', () => {
        editingColours = !editingColours;
        const editArea = document.getElementById('colour-edit-area');
        const editBtn = document.getElementById('edit-colours-btn');
        if (editingColours) {
            editArea.classList.remove('hidden');
            editBtn.textContent = 'Done';
            editBtn.className = 'btn btn-sm btn-primary';
        } else {
            editArea.classList.add('hidden');
            editBtn.textContent = 'Edit';
            editBtn.className = 'btn btn-sm btn-outline';
        }
        loadColourRoster();
    });

    document.getElementById('add-colour-btn').addEventListener('click', async () => {
        const name = document.getElementById('new-colour-name').value.trim();
        if (!name) {
            App.showToast('Enter a colour name.');
            return;
        }
        try {
            await fetch('/api/colours', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name })
            });
            document.getElementById('new-colour-name').value = '';
            loadColourRoster();
            App.showToast('Colour added.');
        } catch (e) {
            App.showToast('Error: ' + e.message);
        }
    });

    // Excel Sync — load status on settings page
    async function loadSyncStatus() {
        try {
            const status = await API.getExcelSyncStatus();
            const el = document.getElementById('excel-sync-status');
            if (!el) return;
            if (status && status.synced_at) {
                const pushed = status.rows_pushed || 0;
                const pulled = status.rows_pulled || 0;
                el.innerHTML = `
                    <p style="font-size:13px;margin:0">
                        Last sync: <strong>${status.synced_at}</strong><br>
                        Pushed: ${pushed} rows | Pulled: ${pulled} rows
                    </p>`;
            } else {
                el.innerHTML = '<p class="text-muted" style="font-size:13px">No sync yet.</p>';
            }
        } catch {
            const el = document.getElementById('excel-sync-status');
            if (el) el.innerHTML = '<p class="text-muted" style="font-size:13px">Could not load sync status.</p>';
        }
    }
    loadSyncStatus();

    // Sync Repair Log button
    const EXCEL_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6zm-1 2l5 5h-5V4zm-2.5 7.5L14 16h-2.5v4h-3v-4H6l4.5-4.5z" fill="#217346"/></svg>';
    document.getElementById('sync-repair-log-btn').addEventListener('click', async () => {
        const btn = document.getElementById('sync-repair-log-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Syncing...';
        try {
            const result = await API.triggerExcelSync();
            const errors = result.errors?.length > 0 ? ` (${result.errors.length} warnings)` : '';
            App.showToast(`Repair Log sync: ${result.rows_pushed} pushed, ${result.rows_pulled} pulled${errors}`);
            loadSyncStatus();
        } catch (e) {
            App.showToast('Sync error: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = EXCEL_SVG + ' Sync Repair Log';
        }
    });

    // Sync Weekly Report button
    document.getElementById('sync-weekly-report-btn').addEventListener('click', async () => {
        const btn = document.getElementById('sync-weekly-report-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Syncing...';
        try {
            const result = await API.syncWeeklyReport();
            const errors = result.errors?.length > 0 ? ` (${result.errors.length} warnings)` : '';
            App.showToast(`Weekly Report sync: ${result.rows_updated} updated${errors}`);
        } catch (e) {
            App.showToast('Weekly Report sync error: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = EXCEL_SVG + ' Sync Weekly Report';
        }
    });

    // Sync Comm Log button
    document.getElementById('sync-comm-log-btn').addEventListener('click', async () => {
        const btn = document.getElementById('sync-comm-log-btn');
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner" style="width:14px;height:14px;border-width:2px"></span> Syncing...';
        try {
            const result = await API.syncCommLog();
            App.showToast(`Comm Log sync: ${result.imported_from_excel} imported, ${result.pushed_to_excel} pushed`);
        } catch (e) {
            App.showToast('Comm Log sync error: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = EXCEL_SVG + ' Sync Comm Log';
        }
    });

    // Sync Maintenance Log button
    document.getElementById('sync-maint-btn').addEventListener('click', async () => {
        const btn = document.getElementById('sync-maint-btn');
        btn.disabled = true;
        btn.textContent = 'Syncing...';
        try {
            const result = await API.syncMaintenance('two_way');
            App.showToast(`Maintenance sync: ${result.imported} imported`);
        } catch (e) {
            App.showToast('Maintenance sync error: ' + e.message);
        } finally {
            btn.disabled = false;
            btn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" style="flex-shrink:0"><path d="M22.7 19l-9.1-9.1c.9-2.3.4-5-1.5-6.9-2-2-5-2.4-7.4-1.3L9 6 6 9 1.6 4.7C.4 7.1.9 10.1 2.9 12.1c1.9 1.9 4.6 2.4 6.9 1.5l9.1 9.1c.4.4 1 .4 1.4 0l2.3-2.3c.5-.4.5-1.1.1-1.4z" fill="#217346"></path></svg> Sync Maintenance Log';
        }
    });

    // Reset & Reimport buttons
    function _wireResetBtn(btnId, syncType, label) {
        const btn = document.getElementById(btnId);
        if (!btn) return;
        btn.addEventListener('click', async () => {
            if (!confirm(`Reset ${label}? This will DELETE all ${label.toLowerCase()} data from the app and reimport from Excel. This cannot be undone.`)) return;
            btn.disabled = true;
            btn.textContent = 'Resetting...';
            try {
                const result = await API.resetSync(syncType);
                const count = result.rows_pushed || result.rows_pulled || result.imported || result.rows_updated || 0;
                App.showToast(`${label} reset — ${count} records imported`);
            } catch (e) {
                App.showToast('Reset error: ' + e.message);
            } finally {
                btn.disabled = false;
                btn.textContent = `Reset ${label}`;
            }
        });
    }
    _wireResetBtn('reset-repairs-btn', 'repairs', 'Repair Log');
    _wireResetBtn('reset-weekly-btn', 'weekly_report', 'Weekly Report');
    _wireResetBtn('reset-comm-btn', 'comm_log', 'Comm Log');
    _wireResetBtn('reset-maint-btn', 'maintenance', 'Maintenance Log');

    // Settings button
    document.getElementById('sync-settings-btn').addEventListener('click', async () => {
        let config;
        try {
            config = await API.getExcelSyncConfig();
        } catch {
            App.showToast('Could not load sync config');
            return;
        }

        const colMapRows = (config.column_map || []).map((m, i) => `
            <tr>
                <td><input type="text" class="form-input" style="width:50px;padding:4px" value="${m.excel_col}" data-idx="${i}" data-field="excel_col"></td>
                <td><input type="text" class="form-input" style="padding:4px" value="${m.db_field}" data-idx="${i}" data-field="db_field"></td>
                <td><input type="text" class="form-input" style="padding:4px" value="${m.label}" data-idx="${i}" data-field="label"></td>
            </tr>
        `).join('');

        const { close, el } = App.showModal('Excel Sync Settings', `
            <div class="form-group">
                <label class="form-label">Excel File Path</label>
                <input type="text" class="form-input" id="sync-excel-path" value="${config.excel_path || ''}">
            </div>
            <div class="form-row">
                <div class="form-group">
                    <label class="form-label">Sheet Name</label>
                    <input type="text" class="form-input" id="sync-sheet-name" value="${config.sheet_name || 'Repair Log'}">
                </div>
                <div class="form-group">
                    <label class="form-label">Header Row</label>
                    <input type="number" class="form-input" id="sync-header-row" value="${config.header_row || 1}" min="1">
                </div>
            </div>
            <div class="form-group">
                <label class="form-label">Week Start Day</label>
                <select class="form-input" id="sync-week-start">
                    ${['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'].map(d =>
                        `<option value="${d.toLowerCase()}" ${(config.week_start_day || 'thursday') === d.toLowerCase() ? 'selected' : ''}>${d}</option>`
                    ).join('')}
                </select>
            </div>
            <div class="form-group">
                <label class="form-label">Comm Log Path</label>
                <input type="text" class="form-input" id="sync-comm-path" value="${config.comm_log_path || ''}" placeholder="Path to Communication Log.xlsx">
            </div>
            <div class="form-group">
                <label class="form-label">Maintenance Log Path</label>
                <input type="text" class="form-input" id="sync-heater-path" value="${config.heater_path || ''}" placeholder="Path to HEATER.xlsx">
            </div>
            <div class="form-group">
                <label class="form-label" style="display:flex;align-items:center;gap:8px">
                    <input type="checkbox" id="sync-auto" ${config.auto_sync ? 'checked' : ''}>
                    Auto-sync after each repair
                </label>
            </div>
            <details class="mb-12">
                <summary style="cursor:pointer;font-size:13px;color:var(--primary)">Column Mapping</summary>
                <table style="width:100%;font-size:13px;border-collapse:collapse;margin-top:8px" id="col-map-table">
                    <thead>
                        <tr style="border-bottom:1px solid var(--border)">
                            <th style="text-align:left;padding:4px">Col</th>
                            <th style="text-align:left;padding:4px">DB Field</th>
                            <th style="text-align:left;padding:4px">Label</th>
                        </tr>
                    </thead>
                    <tbody>${colMapRows}</tbody>
                </table>
            </details>
            <button class="btn btn-primary btn-block" id="save-sync-config">Save Settings</button>
        `);

        el.querySelector('#save-sync-config').addEventListener('click', async () => {
            const newConfig = {
                excel_path: el.querySelector('#sync-excel-path').value,
                sheet_name: el.querySelector('#sync-sheet-name').value,
                header_row: parseInt(el.querySelector('#sync-header-row').value) || 1,
                auto_sync: el.querySelector('#sync-auto').checked,
                week_start_day: el.querySelector('#sync-week-start').value,
                comm_log_path: el.querySelector('#sync-comm-path').value,
                heater_path: el.querySelector('#sync-heater-path').value,
            };

            // Read column map from table
            const inputs = el.querySelectorAll('#col-map-table input[data-idx]');
            const colMap = [...(config.column_map || [])];
            inputs.forEach(inp => {
                const idx = parseInt(inp.dataset.idx);
                const field = inp.dataset.field;
                if (colMap[idx]) colMap[idx][field] = inp.value;
            });
            newConfig.column_map = colMap;

            try {
                await API.updateExcelSyncConfig(newConfig);
                App.showToast('Sync settings saved');
                close();
            } catch (e) {
                App.showToast('Error saving: ' + e.message);
            }
        });
    });

    // Feedback buttons
    function showFeedbackModal(type) {
        const title = type === 'bug' ? 'Report a Bug' : 'Request a Feature';
        const placeholder = type === 'bug'
            ? 'Describe what happened and what you expected...'
            : 'Describe the feature you would like...';
        const shift = AppState.get('activeShift');
        const user = getMyOperator() || (shift && shift.operators ? shift.operators.filter(o => !o.clock_out).map(o => o.operator)[0] || '' : '');

        const { close, el } = App.showModal(title, `
            <textarea class="wizard-input" id="feedback-text" placeholder="${placeholder}" style="font-size:14px;resize:none;height:120px"></textarea>
            <button class="btn btn-primary btn-block mt-12" id="submit-feedback-btn">Submit</button>
        `);

        el.querySelector('#submit-feedback-btn').addEventListener('click', async () => {
            const text = el.querySelector('#feedback-text').value.trim();
            if (!text) { App.showToast('Please enter a description.'); return; }
            try {
                await API.submitFeedback({ type, message: text, user });
                App.showToast('Thank you for your feedback.');
                close();
            } catch (e) {
                App.showToast('Error: ' + e.message);
            }
        });
    }

    document.getElementById('report-bug-btn').addEventListener('click', () => showFeedbackModal('bug'));
    document.getElementById('request-feature-btn').addEventListener('click', () => showFeedbackModal('feature'));
});


// ---- Initialize ----
document.addEventListener('DOMContentLoaded', () => {
    App.init();
    document.getElementById('refresh-btn').addEventListener('click', () => location.reload());
});
