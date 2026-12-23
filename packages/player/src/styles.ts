export const PLAYER_STYLES = `
:host {
  display: block;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #e2e8f0;
  --fc-bg: #0f111a;
  --fc-bar-bg: #161926;
  --fc-border: rgba(148, 163, 184, 0.16);
  --fc-accent: #38bdf8;
  --fc-live: #10b981;
  --fc-live-soft: rgba(16, 185, 129, 0.16);
  --fc-warn: #f59e0b;
  --fc-danger: #f43f5e;
  --fc-muted: #94a3b8;
}

.fc-shell {
  border: 1px solid var(--fc-border);
  border-radius: 12px;
  overflow: hidden;
  background: var(--fc-bg);
  box-shadow: 0 24px 60px -20px rgba(0, 0, 0, 0.65);
}

.fc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  background: var(--fc-bar-bg);
  border-bottom: 1px solid var(--fc-border);
}

.fc-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.fc-dots {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}

.fc-dot {
  width: 10px;
  height: 10px;
  border-radius: 999px;
}
.fc-dot.red { background: #ef4444; }
.fc-dot.yellow { background: #eab308; }
.fc-dot.green { background: #22c55e; }

.fc-title {
  font-size: 13px;
  font-weight: 600;
  color: #f1f5f9;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fc-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  flex-shrink: 0;
  border: 1px solid transparent;
}

.fc-badge.replay {
  background: rgba(56, 189, 248, 0.12);
  color: #7dd3fc;
  border-color: rgba(56, 189, 248, 0.25);
}

.fc-badge.loading {
  background: rgba(245, 158, 11, 0.12);
  color: #fcd34d;
  border-color: rgba(245, 158, 11, 0.3);
}

.fc-badge.live {
  background: var(--fc-live-soft);
  color: #6ee7b7;
  border-color: rgba(16, 185, 129, 0.35);
}

.fc-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}

.fc-badge.live .fc-badge-dot {
  box-shadow: 0 0 8px var(--fc-live);
}

.fc-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  font-size: 12px;
  border-bottom: 1px solid var(--fc-border);
}

.fc-banner.info {
  background: rgba(16, 185, 129, 0.09);
  color: #a7f3d0;
}

.fc-banner.error {
  background: rgba(244, 63, 94, 0.12);
  color: #fda4af;
}

.fc-banner.loading {
  background: rgba(245, 158, 11, 0.1);
  color: #fcd34d;
  position: relative;
  overflow: hidden;
}

.fc-banner.loading::after {
  content: "";
  position: absolute;
  left: -40%;
  bottom: 0;
  width: 40%;
  height: 2px;
  background: linear-gradient(90deg, transparent, #f59e0b, #38bdf8, transparent);
  animation: fc-indeterminate 1.2s ease-in-out infinite;
}

@keyframes fc-indeterminate {
  0% { left: -40%; }
  100% { left: 100%; }
}

.fc-banner[hidden] {
  display: none;
}

.fc-terminal-wrap {
  padding: 10px 12px;
  background: var(--fc-bg);
  overflow-x: auto;
  min-height: 280px;
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.fc-main-area {
  display: flex;
  align-items: stretch;
  background: var(--fc-bg);
}

.fc-files-drawer {
  width: 270px;
  flex: 0 0 270px;
  border-left: 1px solid var(--fc-border);
  background: #111522;
  display: flex;
  flex-direction: column;
  max-height: 460px;
}

.fc-files-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid var(--fc-border);
  font-size: 11px;
  font-weight: 700;
  color: var(--fc-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.fc-files-list {
  padding: 6px;
  overflow-y: auto;
  max-height: 170px;
  border-bottom: 1px solid var(--fc-border);
}

.fc-file-row {
  width: 100%;
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: #cbd5e1;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  padding: 4px 6px;
  border-radius: 5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  cursor: pointer;
  text-align: left;
}

.fc-file-row:hover {
  background: rgba(255, 255, 255, 0.06);
}

.fc-file-row.active {
  background: rgba(56, 189, 248, 0.14);
  border-color: rgba(56, 189, 248, 0.35);
  color: #f0f9ff;
}

.fc-file-row.deleted {
  color: #fda4af;
  text-decoration: line-through;
  opacity: 0.72;
}

.fc-file-path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fc-file-badge {
  flex-shrink: 0;
  font-weight: 800;
  font-size: 10px;
  padding: 1px 4px;
  border-radius: 4px;
}

.fc-file-badge.added { color: #6ee7b7; background: rgba(16, 185, 129, 0.16); }
.fc-file-badge.modified { color: #fcd34d; background: rgba(245, 158, 11, 0.16); }
.fc-file-badge.deleted { color: #fda4af; background: rgba(244, 63, 94, 0.16); }

.fc-file-preview {
  flex: 1 1 auto;
  margin: 0;
  padding: 8px 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  line-height: 1.45;
  color: #cbd5e1;
  background: #0b0e17;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}

.fc-header-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.fc-challenge-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  background: rgba(56, 189, 248, 0.06);
  border-bottom: 1px solid var(--fc-border);
  font-size: 12px;
}

.fc-challenge-bar.passed {
  background: rgba(16, 185, 129, 0.12);
}

.fc-challenge-bar.failed {
  background: rgba(244, 63, 94, 0.09);
}

.fc-challenge-goal {
  color: #e2e8f0;
  min-width: 0;
  flex: 1 1 200px;
}

.fc-challenge-status {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
}

.fc-challenge-status.passed { color: #6ee7b7; background: rgba(16, 185, 129, 0.2); }
.fc-challenge-status.failed { color: #fda4af; background: rgba(244, 63, 94, 0.2); }
.fc-challenge-status.checking { color: #fcd34d; background: rgba(245, 158, 11, 0.2); }

.fc-btn.tiny {
  padding: 3px 8px;
  font-size: 11px;
}

@media (max-width: 680px) {
  .fc-main-area {
    flex-direction: column;
  }
  .fc-files-drawer {
    width: 100%;
    flex: none;
    border-left: none;
    border-top: 1px solid var(--fc-border);
  }
}

.fc-poster-overlay {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle at center, rgba(15, 17, 26, 0.25), rgba(8, 11, 18, 0.62));
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  z-index: 4;
  backdrop-filter: blur(0.6px);
}

.fc-poster-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.fc-poster-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.88);
  color: #f8fafc;
  font-size: 13px;
  font-weight: 700;
  padding: 10px 18px;
  border-radius: 999px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  transition: transform 120ms ease, background 120ms ease, border-color 120ms ease;
}

.fc-poster-btn:hover {
  transform: translateY(-1px) scale(1.02);
  border-color: rgba(56, 189, 248, 0.65);
  background: rgba(15, 23, 42, 0.96);
}

.fc-poster-btn.takeover {
  background: rgba(2, 132, 199, 0.92);
  border-color: #38bdf8;
}

.fc-poster-hint {
  font-size: 11px;
  color: rgba(226, 232, 240, 0.78);
  background: rgba(15, 23, 42, 0.65);
  padding: 3px 10px;
  border-radius: 999px;
}

.fc-error-panel {
  padding: 28px 20px;
  text-align: center;
  color: #fda4af;
  font-size: 13px;
  line-height: 1.5;
}

.fc-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: var(--fc-bar-bg);
  border-top: 1px solid var(--fc-border);
}

.fc-btn {
  appearance: none;
  border: 1px solid var(--fc-border);
  background: rgba(255, 255, 255, 0.04);
  color: #f1f5f9;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 11px;
  border-radius: 7px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
}

.fc-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.09);
  border-color: rgba(148, 163, 184, 0.35);
}

.fc-btn:active:not(:disabled) {
  transform: translateY(1px);
}

.fc-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.fc-btn.primary {
  background: #0284c7;
  border-color: #38bdf8;
  color: #f0f9ff;
}

.fc-btn.primary:hover:not(:disabled) {
  background: #0369a1;
}

.fc-btn.live-action {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(16, 185, 129, 0.4);
  color: #6ee7b7;
}

.fc-btn.live-action:hover:not(:disabled) {
  background: rgba(16, 185, 129, 0.25);
}

.fc-time {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  color: var(--fc-muted);
  white-space: nowrap;
}

.fc-timeline {
  position: relative;
  flex: 1 1 180px;
  height: 24px;
  display: flex;
  align-items: center;
  cursor: pointer;
}

.fc-track {
  position: relative;
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.22);
}

.fc-fill {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #38bdf8, #10b981);
  pointer-events: none;
}

.fc-checkpoints {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.fc-cp-dot {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: #0f172a;
  border: 2px solid #38bdf8;
  transform: translate(-50%, -50%);
  pointer-events: auto;
  cursor: pointer;
  padding: 0;
  transition: transform 120ms ease, background 120ms ease;
}

.fc-cp-dot:hover {
  transform: translate(-50%, -50%) scale(1.3);
  background: #38bdf8;
}

.fc-cp-dot.active {
  border-color: #10b981;
  background: #10b981;
}

.fc-actions-right {
  display: flex;
  align-items: center;
  gap: 8px;
}

.fc-hidden {
  display: none !important;
}

.fc-challenge-hint-text {
  flex: 1 1 100%;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: #fde68a;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.25);
  border-radius: 6px;
  padding: 5px 8px;
}

.fc-suggestions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: rgba(15, 23, 42, 0.55);
  border-top: 1px solid var(--fc-border);
}

.fc-suggestions-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--fc-muted);
  white-space: nowrap;
}

.fc-suggestions-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fc-sug-chip {
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.28);
  background: rgba(56, 189, 248, 0.08);
  color: #bae6fd;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  padding: 4px 9px;
  border-radius: 999px;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.fc-sug-chip:hover:not(:disabled) {
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(56, 189, 248, 0.55);
}

.fc-sug-chip:disabled {
  opacity: 0.55;
  cursor: wait;
}

.fc-caption-bar {
  padding: 7px 14px;
  font-size: 12px;
  line-height: 1.45;
  color: #dbeafe;
  background: rgba(30, 41, 59, 0.72);
  border-top: 1px solid var(--fc-border);
}

.fc-touch-keys {
  display: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 7px 12px;
  background: #101420;
  border-top: 1px solid var(--fc-border);
}

.fc-touch-keys.forced {
  display: flex;
}

@media (pointer: coarse), (max-width: 720px) {
  .fc-touch-keys.live {
    display: flex;
  }
}

.fc-key-pill {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: rgba(255, 255, 255, 0.06);
  color: #e2e8f0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  font-weight: 700;
  padding: 5px 10px;
  border-radius: 6px;
  cursor: pointer;
}

.fc-key-pill:active {
  background: rgba(56, 189, 248, 0.25);
  border-color: #38bdf8;
}

.fc-files-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.fc-diff-add {
  display: block;
  background: rgba(16, 185, 129, 0.16);
  color: #86efac;
}

.fc-diff-remove {
  display: block;
  background: rgba(244, 63, 94, 0.16);
  color: #fda4af;
}

.fc-diff-same {
  display: block;
  color: #94a3b8;
}

.fc-challenge-checks {
  flex: 1 1 100%;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fc-check-item {
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid transparent;
}

.fc-check-item.passed {
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.14);
  border-color: rgba(16, 185, 129, 0.3);
}

.fc-check-item.failed {
  color: #fda4af;
  background: rgba(244, 63, 94, 0.14);
  border-color: rgba(244, 63, 94, 0.3);
}

.fc-recovery-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  font-size: 12px;
  color: #fde68a;
  background: rgba(245, 158, 11, 0.12);
  border-bottom: 1px solid rgba(245, 158, 11, 0.28);
}
`;
