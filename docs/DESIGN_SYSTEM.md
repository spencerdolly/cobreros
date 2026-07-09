# COBREROS Design System Reference

## Design Tokens (CSS Custom Properties)

All values live in `static/css/styles.css` under `:root`. Always use `var(--token)` — never raw values.

### Colors
| Token | Value | Usage |
|-------|-------|-------|
| `--primary` | `#00917b` | Interactive elements, links, active states |
| `--primary-dark` | `#00735f` | Hover/pressed states |
| `--primary-light` | `#33b09e` | Subtle highlights |
| `--success` | `#00917b` | Confirmation, completed states |
| `--warning` | `#db9900` | Caution, pending, attention needed |
| `--danger` | `#e74c3c` | Destructive actions, errors, unrepairable |
| `--bg` | `#f5f6f5` | Page background |
| `--bg-card` | `#ffffff` | Card/panel background |
| `--text` | `#231916` | Primary text |
| `--text-muted` | `#6b6360` | Secondary text, labels |
| `--border` | `#ddd9d7` | Dividers, input borders |
| `--accent` | `#db9900` | Highlight, badges |

### Spacing Scale (4px base)
| Token | Value | Usage |
|-------|-------|-------|
| `--space-1` | `0.25rem` (4px) | Tight inner padding |
| `--space-2` | `0.5rem` (8px) | Default gap between inline elements |
| `--space-3` | `0.75rem` (12px) | Touch target gaps, small section padding |
| `--space-4` | `1rem` (16px) | Card padding, form group spacing |
| `--space-5` | `1.5rem` (24px) | Section spacing |
| `--space-6` | `2rem` (32px) | Large section gaps |
| `--space-7` | `3rem` (48px) | Page-level spacing |
| `--space-8` | `4rem` (64px) | Hero/header spacing |

### Touch Targets
| Token | Value | Usage |
|-------|-------|-------|
| `--touch-min` | `3.5rem` (56px) | Minimum for all interactive elements |
| `--touch-comfortable` | `4rem` (64px) | Primary action buttons |
| `--touch-gap` | `0.75rem` (12px) | Minimum gap between targets |
| `--tap-target` | `48px` | Legacy token (use --touch-min for new work) |

### Typography
| Token | Value | Usage |
|-------|-------|-------|
| `--font-size-xs` | `0.75rem` (12px) | Timestamps, fine print only |
| `--font-size-sm` | `0.875rem` (14px) | Labels, captions |
| `--font-size-base` | `1.125rem` (18px) | Body text, descriptions |
| `--font-size-lg` | `1.5rem` (24px) | Data values, slab counts |
| `--font-size-xl` | `2rem` (32px) | Section headers |
| `--font-size-2xl` | `2.5rem` (40px) | Page titles (rarely used) |

### Animation
| Token | Value | Usage |
|-------|-------|-------|
| `--duration-fast` | `120ms` | Toggles, tab switches, button press |
| `--duration-normal` | `260ms` | Modal open/close, toast appear |
| `--duration-slow` | `400ms` | Page transitions, panel slides |
| `--easing-standard` | `cubic-bezier(0.4, 0, 0.2, 1)` | All transitions |

### Z-Index Scale
| Token | Value | Usage |
|-------|-------|-------|
| `--z-dropdown` | `100` | Custom dropdowns |
| `--z-modal-backdrop` | `200` | Modal backdrop overlay |
| `--z-modal` | `300` | Modal content |
| `--z-toast` | `400` | Toast notifications (always on top) |

---

## Component Catalog

### Buttons
```html
<button class="btn btn-primary">Primary Action</button>
<button class="btn btn-danger">Destructive</button>
<button class="btn btn-outline">Secondary</button>
<button class="btn btn-success">Confirm</button>
<button class="btn btn-sm btn-outline">Small</button>
<button class="btn btn-lg btn-primary btn-block">Full-width Large</button>
```
Rules: Always use `.btn` base class. Use `.btn-block` for full-width. Use `.btn-lg` for primary page actions (min 64px height). Use `.btn-sm` for inline/toolbar actions.

### Cards
```html
<div class="card">
    <h3 class="card-title">Section Title</h3>
    <!-- content -->
</div>
```
Rules: Default padding 16px. Use `var(--shadow)` elevation. Stack with `mt-12` spacing between cards.

### Form Inputs
```html
<label class="form-label">Field Name</label>
<input type="text" class="form-input" name="field">
<select class="form-select">...</select>
<textarea class="form-textarea">...</textarea>
```
Rules: Full-width by default. Min-height 48px. Label always above input.

### Wizard Inputs (larger for mobile)
```html
<div class="wizard-field">
    <label>Field Name</label>
    <input class="wizard-input" placeholder="...">
</div>
```
Rules: Used inside `.wizard-step` containers. Larger touch targets than `.form-input`.

### Custom Dropdowns (not native select)
```html
<div class="custom-dropdown" id="my-dd">
    <div class="custom-dropdown-display">Selected Value</div>
    <div class="custom-dropdown-list">
        <div class="custom-dropdown-item" data-val="a">Option A</div>
    </div>
</div>
<input type="hidden" id="my-field" value="">
```
Rules: Toggle `.open` class on click. Set `.filled` when value selected. Wire with `wireCustomDropdown(ddEl, hiddenInput)` helper.

### Modals
```html
<!-- Created via JS — simple DOM overlay -->
const backdrop = document.createElement('div');
backdrop.className = 'modal-backdrop';
backdrop.innerHTML = `
    <div class="modal-content">
        <div class="modal-title">Title</div>
        <div class="modal-body">...</div>
    </div>
`;
document.body.appendChild(backdrop);
```
Rules: NEVER use `history.pushState`. Close on backdrop click and cancel button. Use `App.showModal(title, html)` helper for simple modals.

### Toast Notifications
```js
App.showToast('Message here');  // auto-dismisses after 3s
```

### Spinner (loading)
```html
<div class="spinner"></div>
<!-- Small inline: -->
<span class="spinner" style="width:14px;height:14px;border-width:2px"></span>
```

### Wizard Step Layout
```html
<div class="wizard-step">
    <div class="wizard-step-title">Step N of M — Context</div>
    <!-- fields -->
    <div class="wizard-btn-row">
        <button class="btn btn-outline wizard-next-btn">Back</button>
        <button class="btn btn-primary wizard-next-btn">Next</button>
    </div>
</div>
```

### Task Toggle Buttons (checklists)
```html
<div class="task-toggle-group">
    <button class="task-toggle-btn yes">&#10003;</button>
    <button class="task-toggle-btn no">&#10007;</button>
    <button class="task-toggle-btn na">N/A</button>
</div>
```
Rules: Add `.selected` to active state. Green for yes, red for no, gray for N/A.

### Log Rows (record lists)
```html
<div class="log-row" data-id="123" data-type="repair">
    <span class="log-row-colour">Monsoon</span>
    <span class="log-row-lot">2590</span>
    <span class="log-row-slab">0575</span>
    <span class="log-row-op">SD</span>
    <span class="log-row-grade grade-pass">Pass</span>
</div>
```

---

## Utility Classes
| Class | Effect |
|-------|--------|
| `.hidden` | `display: none` |
| `.text-center` | `text-align: center` |
| `.text-muted` | `color: var(--text-muted)` |
| `.flex` | `display: flex` |
| `.flex-col` | `flex-direction: column` |
| `.justify-between` | `justify-content: space-between` |
| `.items-center` | `align-items: center` |
| `.gap-8` | `gap: 8px` |
| `.mb-8` | `margin-bottom: 8px` |
| `.mb-12` | `margin-bottom: 12px` |
| `.mt-8` | `margin-top: 8px` |
| `.mt-12` | `margin-top: 12px` |
| `.mt-16` | `margin-top: 16px` |
| `.btn-block` | `width: 100%` |

---

## Dark Mode
All components automatically support dark mode via `[data-theme="dark"]` selectors in styles.css. Use CSS custom properties and dark mode is handled. Never hardcode light-mode colors.
