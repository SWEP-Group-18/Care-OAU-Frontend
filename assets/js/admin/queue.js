import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Admin Queue Management Logic
 * Controls outpatient queue callboard, patient transitions (Called, In Progress, Completed, No-Show),
 * and emergency triage overrides.
 */

import { QueueService } from '../services/queue-service.js';
import { AdminSidebar } from '../components/admin-sidebar.js';
import { Header } from '../components/header.js';
import { Toast } from '../components/toast.js';
import { Modal } from '../components/modal.js';
import { Utils } from '../core/utils.js';
import { APP_CONFIG } from '../core/config.js';
import { Storage } from '../core/storage.js';
import { socket } from '../core/socket.js';

let activeStatusFilter = 'all';
let currentActiveItem = null;
const expandedQueueItems = new Set();

let queueRefreshPromise = null;
let queueRefreshRequested = false;

let shouldAnimateQueueMovement = false;
let recentlyCompletedQueueId = null;
let completedQueueTimer = null;

let suppressQueueSocketRefresh = false;

let isQueuePageActive = false;
let queuePageSession = 0;
let queueControlsController = null;

export async function initializeQueue() {
    if (isQueuePageActive) return;
    if (!Navigation.requireAuth('admin')) return;

    isQueuePageActive = true;
    queuePageSession++;

    queueControlsController = new AbortController();

    initControls();

    socket.off('queue:created', handleQueueChange);
    socket.off('queue:updated', handleQueueChange);

    socket.on('queue:created', handleQueueChange);
    socket.on('queue:updated', handleQueueChange);

    updateActiveStatusFilterTab();

    refreshQueue();
    loadActivePatient();
}

export function destroyQueue() {
    isQueuePageActive = false;
    queuePageSession++;

    socket.off('queue:created', handleQueueChange);
    socket.off('queue:updated', handleQueueChange);

    queueControlsController?.abort();
    queueControlsController = null;

    if (completedQueueTimer) {
        clearTimeout(completedQueueTimer);
        completedQueueTimer = null;
    }

    suppressQueueSocketRefresh = false;
}

function showQueueLoader() {
    const queueList = document.getElementById('queue-list');

    if (!queueList || queueList.children.length > 0) return;

    queueList.innerHTML = `
        <div style="text-align: center; padding: var(--space-8);">
            <div class="spinner" style="margin: 0 auto var(--space-2);"></div>
            <p class="text-xs text-muted">Loading patient queue...</p>
        </div>
    `;
}

function handleQueueChange(data) {
    if (!isQueuePageActive) return;
    if (!data?.queue) return;

    // The pending action already schedules its own queue refresh.
    if (suppressQueueSocketRefresh) return;

    shouldAnimateQueueMovement = true;

    refreshQueue();
    loadActivePatient();
}

function updateActiveStatusFilterTab() {
    const tabs = document.getElementById('queue-status-tabs');

    if (!tabs) return;

    tabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
        btn.classList.toggle(
            'active',
            btn.dataset.status === activeStatusFilter
        );
    });
}

function initControls() {
    const tabs = document.getElementById('queue-status-tabs');

    if (tabs) {
        updateActiveStatusFilterTab();

        tabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const selectedFilter = btn.dataset.status;

                if (selectedFilter === activeStatusFilter) return;

                activeStatusFilter = selectedFilter;

                updateActiveStatusFilterTab();

                refreshQueue();
            }, { signal: queueControlsController.signal });
        });
    }

    // Queue list interactions
    const queueList = document.getElementById('queue-list');

    if (queueList) {
        queueList.addEventListener('click', event => {
            const toggle = event.target.closest('[data-queue-toggle]');

            if (toggle) {
                const queueId = toggle.dataset.queueId;

                if (expandedQueueItems.has(queueId)) {
                    expandedQueueItems.delete(queueId);
                } else {
                    expandedQueueItems.add(queueId);
                }

                refreshQueue();
                return;
            }

            const action = event.target.closest('[data-queue-action]');

            if (action && action.dataset.queueAction === 'no-show') {
                window.qmMarkNoShowDirect(action.dataset.queueId);
            }

            if (action && action.dataset.queueAction === 'cancel') {
                window.qmCancelQueueDirect(action.dataset.queueId);
                return;
            }
        }, { signal: queueControlsController.signal });
    }

    // Caller console buttons
    const btnCallNext = document.getElementById('qm-btn-call-next');
    const btnStart = document.getElementById('qm-btn-start-consult');
    const btnComplete = document.getElementById('qm-btn-complete');
    const btnNoShow = document.getElementById('qm-btn-noshow');
    const btnEmergency = document.getElementById('btn-emergency-call');

    // Call next patient
    if (btnCallNext) {
        btnCallNext.addEventListener('click', async () => {
            btnCallNext.disabled = true;

            try {
                const res = await QueueService.callNextPatient();

                if (!res.success) {
                    Toast.info(res.message);
                    return;
                }

                currentActiveItem = res.patient;
                updateCallerUI();

                Toast.success(
                    `Now Calling Ticket ${res.patient.queueNumber}: ${res.patient.studentName || 'Student'}`
                );

                await refreshQueue();

            } catch (err) {
                console.error('[Queue] Failed to call next patient:', err);
                Toast.error('Unable to call the next patient.');

            } finally {
                updateCallerUI();
            }
        }, { signal: queueControlsController.signal });
    }

    // Start consultation
    if (btnStart) {
        btnStart.addEventListener('click', async () => {
            if (!currentActiveItem) return;

            const patient = currentActiveItem;
            btnStart.disabled = true;

            try {
                const result = await QueueService.startConsultation(
                    patient.publicId
                );

                if (!result.success) {
                    Toast.warning(result.message);
                    return;
                }

                currentActiveItem.status = APP_CONFIG.QUEUE_STATUS.IN_PROGRESS;

                updateCallerUI();

                Toast.success(
                    `Consultation started for ${patient.studentName || 'Student'}`
                );

                await refreshQueue();

            } catch (err) {
                console.error('[Queue] Failed to start consultation:', err);
                Toast.error('Unable to start the consultation.');

            } finally {
                updateCallerUI();
            }
        }, { signal: queueControlsController.signal });
    }

    // Complete visit
    if (btnComplete) {
        btnComplete.addEventListener('click', async () => {
            if (!currentActiveItem) return;

            const patient = currentActiveItem;
            const patientId = String(patient.publicId || patient.id || '');

            if (!patientId) {
                Toast.error('Unable to identify this queue patient.');
                return;
            }

            btnComplete.disabled = true;

            try {
                const result = await QueueService.completeVisit(patientId);

                if (!result.success) {
                    Toast.warning(result.message);
                    return;
                }

                // Clear any previous completion timer.
                if (completedQueueTimer) {
                    clearTimeout(completedQueueTimer);
                    completedQueueTimer = null;
                }

                // Keep this completed patient at the top temporarily.
                recentlyCompletedQueueId = patientId;

                currentActiveItem = null;
                updateCallerUI();

                Toast.success(
                    `Consultation completed for ${patient.studentName || 'Student'} (${patient.queueNumber})`
                );

                // Animate the completed patient into the top position.
                shouldAnimateQueueMovement = true;
                await refreshQueue();

                // After 2 seconds, move the patient into History.
                completedQueueTimer = setTimeout(() => {
                    if (!isQueuePageActive) return;

                    recentlyCompletedQueueId = null;
                    completedQueueTimer = null;

                    // Animate the completed patient down and the
                    // remaining patients up into their new positions.
                    shouldAnimateQueueMovement = true;
                    refreshQueue();
                }, 2000);

            } catch (err) {
                recentlyCompletedQueueId = null;

                console.error('[Queue] Failed to complete visit:', err);
                Toast.error('Unable to complete the consultation.');

            } finally {
                updateCallerUI();
            }
        }, { signal: queueControlsController.signal });
    }

    // Mark active patient as No Show
    if (btnNoShow) {
        btnNoShow.addEventListener('click', () => {
            if (!currentActiveItem) return;

            const patient = currentActiveItem;
            const patientId = String(patient.publicId || patient.id || '');

            if (!patientId) {
                Toast.error('Unable to identify this queue patient.');
                return;
            }

            Modal.confirm({
                title: 'Mark No Show?',
                message: `Mark ${patient.studentName || 'Student'} (${patient.queueNumber}) as No Show?`,
                confirmText: 'Mark No Show',
                confirmClass: 'btn-danger',

                onConfirm: async () => {
                    suppressQueueSocketRefresh = true;

                    const result = await QueueService.markNoShow(patientId);

                    if (!result.success) {
                        suppressQueueSocketRefresh = false;
                        Toast.warning(result.message);
                        return false;
                    }

                    Toast.warning(
                        `${patient.studentName || 'Student'} marked as No Show.`
                    );

                    return true;
                },

                onAfterClose: async () => {
                    if (!isQueuePageActive) return;

                    if (completedQueueTimer) {
                        clearTimeout(completedQueueTimer);
                        completedQueueTimer = null;
                    }

                    updateQueueRowStatus(
                        patientId,
                        APP_CONFIG.QUEUE_STATUS.NO_SHOW
                    );

                    currentActiveItem = null;
                    updateCallerUI();

                    await loadActivePatient();

                    scheduleQueueHistoryMove(patientId);
                }
            });
        }, { signal: queueControlsController.signal });
    }

    // Emergency override requires a backend implementation.
    // Do not create emergency queue records in the browser.
    if (btnEmergency) {
        btnEmergency.disabled = true;
        btnEmergency.title = 'Emergency dispatch is not available yet.';
    }
}

function updateQueueRowStatus(patientId, status) {
    const queueList = document.getElementById('queue-list');

    if (!queueList) return;

    const row = [...queueList.querySelectorAll('.queue-item[data-queue-id]')]
        .find(item => item.dataset.queueId === String(patientId));

    if (!row) return;

    const normalizedStatus = String(status).toLowerCase()
        .replace(/\s+/g, '-');

    row.dataset.status = normalizedStatus;

    const statusElement = row.querySelector('.queue-status');

    if (statusElement) {
        statusElement.innerHTML = Utils.getStatusBadge(status);
    }

    row.classList.add('queue-item-finished');

    const actions = row.querySelector('.queue-item-actions');

    if (actions) {
        actions.innerHTML = `
            <span class="queue-no-actions">No further actions</span>
        `;
    }
}

function scheduleQueueHistoryMove(patientId) {
    if (completedQueueTimer) {
        clearTimeout(completedQueueTimer);
        completedQueueTimer = null;
    }

    const currentSession = queuePageSession;

    completedQueueTimer = setTimeout(async () => {
        completedQueueTimer = null;

        if (!isQueuePageActive || currentSession !== queuePageSession) return;

        // Bring the affected patient into view before the animation.
        scrollQueueItemIntoView(patientId);

        // Allow scrolling to settle.
        await new Promise(resolve => setTimeout(resolve, 400));

        if (!isQueuePageActive || currentSession !== queuePageSession) return;

        recentlyCompletedQueueId = null;
        shouldAnimateQueueMovement = true;

        await refreshQueue();
        await loadActivePatient();

        suppressQueueSocketRefresh = false;
    }, 2000);
}

function scrollQueueItemIntoView(patientId) {
    const queueList = document.getElementById('queue-list');
    if (!queueList) return;

    const row = [...queueList.querySelectorAll('.queue-item[data-queue-id]')]
        .find(item => item.dataset.queueId === String(patientId));

    if (!row) return;

    const rect = row.getBoundingClientRect();
    const viewportHeight = window.innerHeight;

    // Don't move the page if the patient is already fully visible.
    if (rect.top >= 0 && rect.bottom <= viewportHeight) {
        return;
    }

    // Only scroll when the patient is outside the visible viewport.
    const targetPosition = viewportHeight * 0.35;
    const scrollAmount = rect.top - targetPosition;

    window.scrollBy({
        top: scrollAmount,
        behavior: 'smooth'
    });
}

async function refreshQueue() {
    if (!isQueuePageActive) return;

    queueRefreshRequested = true;
    showQueueLoader();

    if (queueRefreshPromise) {
        return queueRefreshPromise;
    }

    const currentSession = queuePageSession;

    const isCurrentPage = () =>
        isQueuePageActive && currentSession === queuePageSession;

    queueRefreshPromise = (async () => {
        try {
            while (queueRefreshRequested && isCurrentPage()) {
                queueRefreshRequested = false;

                const queue = await QueueService.getQueue();

                if (!isCurrentPage()) return;

                const waitingCount = queue.filter(
                    q => q.status === APP_CONFIG.QUEUE_STATUS.WAITING
                ).length;

                const countBadge = document.getElementById(
                    'qm-waiting-count-badge'
                );

                if (countBadge) {
                    countBadge.innerHTML = `
                        <strong>${waitingCount}</strong>
                        patient${waitingCount === 1 ? '' : 's'} waiting
                    `;
                }

                const shouldAnimate = shouldAnimateQueueMovement;
                shouldAnimateQueueMovement = false;

                renderQueueTable(queue, {
                    animate: shouldAnimate
                });
            }
        } catch (err) {
            if (!isCurrentPage()) return;

            console.error('[Queue] Error refreshing queue:', err);
            Toast.error(
                'Unable to refresh the patient queue. Please try again.'
            );
        } finally {
            queueRefreshPromise = null;
        }
    })();

    return queueRefreshPromise;
}

async function loadActivePatient() {
    if (!isQueuePageActive) return;

    const currentSession = queuePageSession;

    try {
        const patient = await QueueService.getActivePatient();

        if (!isQueuePageActive || currentSession !== queuePageSession) return;

        currentActiveItem = patient;
        updateCallerUI();
    } catch (err) {
        if (!isQueuePageActive || currentSession !== queuePageSession) return;

        console.error('[QueueManagement] Failed to load active patient:', err);
        currentActiveItem = null;
        updateCallerUI();
    }
}

/**
 * Care-OAU - Active Console Animation Helpers
 */

function playConsoleAnimation(element, animationClass) {
    if (!element) return;

    element.classList.remove(
        'console-ticket-enter',
        'console-details-enter',
        'console-details-exit'
    );

    // Force browser reflow so the animation can restart.
    void element.offsetWidth;

    element.classList.add(animationClass);
}

function updateConsoleText(element, value, options = {}) {
    if (!element) return;

    const nextValue = String(value ?? '');

    const token = String(
        Number(element.dataset.animationToken || 0) + 1
    );

    element.dataset.animationToken = token;

    if (element.textContent === nextValue) return;

    const applyUpdate = () => {
        // Ignore outdated animation callbacks.
        if (element.dataset.animationToken !== token) return;

        element.textContent = nextValue;

        playConsoleAnimation(
            element,
            options.animationClass || 'console-details-enter'
        );
    };

    if (options.exitFirst && element.textContent.trim()) {
        element.classList.remove(
            'console-ticket-enter',
            'console-details-enter',
            'console-details-exit'
        );

        void element.offsetWidth;

        element.classList.add('console-details-exit');

        window.setTimeout(applyUpdate, 180);
        return;
    }

    applyUpdate();
}

/**
 * Controls the active console status indicator.
 */
function updateConsoleStatus(element, status) {
    if (!element) return;

    element.classList.remove(
        'console-status-pulse',
        'console-status-steady',
        'console-status-idle'
    );

    if (status === 'called') {
        element.classList.add('console-status-pulse');
    } else if (status === 'in_progress') {
        element.classList.add('console-status-steady');
    } else {
        element.classList.add('console-status-idle');
    }
}

function updateCallerUI() {
    const elNum = document.getElementById('qm-ticket-number');
    const elName = document.getElementById('qm-patient-name');
    const elRoom = document.getElementById('qm-clinic-room-text');

    const btnCallNext = document.getElementById('qm-btn-call-next');
    const btnStart = document.getElementById('qm-btn-start-consult');
    const btnComplete = document.getElementById('qm-btn-complete');
    const btnNoShow = document.getElementById('qm-btn-noshow');

    // No active patient
    if (!currentActiveItem) {
        if (elNum) {
            elNum.classList.add('ticket-empty');

            updateConsoleText(elNum, '---', {
                animationClass: 'console-ticket-enter'
            });
        }

        if (elName) {
            elName.classList.remove(
                'console-details-enter',
                'console-details-exit',
                'console-status-pulse',
                'console-status-steady',
                'console-status-idle'
            );

            elName.textContent = 'No patient currently called';
        }

        if (elRoom) {
            updateConsoleText(
                elRoom,
                'Consulting Room · Service'
            );
        }

        if (btnCallNext) btnCallNext.disabled = false;
        if (btnStart) btnStart.disabled = true;
        if (btnComplete) btnComplete.disabled = true;
        if (btnNoShow) btnNoShow.disabled = true;

        return;
    }

    const isCalled =
        currentActiveItem.status === APP_CONFIG.QUEUE_STATUS.CALLED;

    const isInProgress =
        currentActiveItem.status === APP_CONFIG.QUEUE_STATUS.IN_PROGRESS;

    const queueNumber = currentActiveItem.queueNumber;

    // Ticket number animation
    if (elNum) {
        elNum.classList.toggle('ticket-empty', !queueNumber);

        updateConsoleText(elNum, queueNumber || '---', {
            animationClass: 'console-ticket-enter'
        });
    }

    // Student name and matric number — completely static
    if (elName) {
        elName.classList.remove(
            'console-details-enter',
            'console-details-exit',
            'console-status-pulse',
            'console-status-steady',
            'console-status-idle'
        );

        elName.textContent =
            `${currentActiveItem.studentName || 'Student'} • ${currentActiveItem.matricNo || 'Not available'}`;
    }

    // Consulting room and service animation
    if (elRoom) {
        const roomDetails =
            `${currentActiveItem.room || 'Consulting Room'} · ${currentActiveItem.serviceName || 'Service'}`;

        updateConsoleText(elRoom, roomDetails);
    }

    // Button states
    if (btnCallNext) btnCallNext.disabled = true;
    if (btnStart) btnStart.disabled = !isCalled;
    if (btnComplete) btnComplete.disabled = !isInProgress;
    if (btnNoShow) btnNoShow.disabled = !isCalled;
}

/**
 * Animate queue rows when their positions change.
 * Uses the FLIP technique (First, Last, Invert, Play).
 */
function animateQueueMovement(queueList, previousPositions) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return;
    }

    const currentRows = queueList.querySelectorAll(
        '.queue-item[data-queue-id]'
    );

    currentRows.forEach(row => {
        const queueId = row.dataset.queueId;
        const previousTop = previousPositions.get(queueId);

        if (previousTop === undefined) return;

        const currentTop = row.getBoundingClientRect().top;
        const difference = previousTop - currentTop;

        if (Math.abs(difference) < 2) return;

        // Start the row at its previous position.
        row.style.transition = 'none';
        row.style.transform = `translateY(${difference}px)`;
        row.style.willChange = 'transform';

        // Force layout before starting the transition.
        void row.offsetHeight;

        requestAnimationFrame(() => {
            row.style.transition =
                'transform 420ms cubic-bezier(0.22, 1, 0.36, 1)';

            row.style.transform = 'translateY(0)';

            row.addEventListener('transitionend', event => {
                if (event.propertyName !== 'transform') return;

                row.style.transition = '';
                row.style.transform = '';
                row.style.willChange = '';
            }, { once: true });
        });
    });
}

function renderQueueTable(queue, { animate = false } = {}) {
    const queueList = document.getElementById('queue-list');
    const patientCount = document.getElementById('qm-patient-count');

    if (!queueList) return;

    // Use the same identifier everywhere.
    const getQueueId = item =>
        String(item.publicId || item.id || '');

    // Capture existing row positions before replacing the list.
    const previousPositions = new Map();

    if (animate) {
        queueList.querySelectorAll('.queue-item[data-queue-id]').forEach(row => {
            previousPositions.set(
                row.dataset.queueId,
                row.getBoundingClientRect().top
            );
        });
    }

    // Extract the numeric part of the original ticket number.
    const getQueueNumber = item => {
        const match = String(item.queueNumber || '').match(/\d+/);
        return match ? Number(match[0]) : Infinity;
    };

    // Called → In Progress → Waiting → History.
    const statusOrder = {
        [APP_CONFIG.QUEUE_STATUS.CALLED]: 0,
        [APP_CONFIG.QUEUE_STATUS.IN_PROGRESS]: 1,
        [APP_CONFIG.QUEUE_STATUS.WAITING]: 2,
        [APP_CONFIG.QUEUE_STATUS.COMPLETED]: 3,
        [APP_CONFIG.QUEUE_STATUS.NO_SHOW]: 3,
        [APP_CONFIG.QUEUE_STATUS.CANCELLED]: 3,
        cancelled: 3,
        Cancelled: 3
    };

    const sortedQueue = [...queue].sort((a, b) => {
        const aId = getQueueId(a);
        const bId = getQueueId(b);

        // Keep the recently finished patient at the top for 2 seconds.
        if (recentlyCompletedQueueId && aId === recentlyCompletedQueueId) {
            return -1;
        }

        if (recentlyCompletedQueueId && bId === recentlyCompletedQueueId) {
            return 1;
        }

        const aOrder = statusOrder[a.status] ?? 99;
        const bOrder = statusOrder[b.status] ?? 99;

        if (aOrder !== bOrder) {
            return aOrder - bOrder;
        }

        // Preserve original ticket numbers within each status group.
        return getQueueNumber(a) - getQueueNumber(b);
    });

    // Apply the selected status filter after sorting.
    const filtered = sortedQueue.filter(item => {
        if (activeStatusFilter === 'all') return true;

        return item.status === activeStatusFilter;
    });

    if (patientCount) {
        patientCount.textContent =
            `${filtered.length} patient${filtered.length === 1 ? '' : 's'}`;
    }

    if (filtered.length === 0) {
        queueList.innerHTML = `
            <div class="queue-empty-state">
                No patients with this status right now.
            </div>
        `;

        return;
    }

    queueList.innerHTML = filtered.map((item, index) => {
        const queueId = getQueueId(item);
        const safeId = Utils.escapeHtml(queueId);
        const detailsId = `queue-details-${index}`;
        const isExpanded = expandedQueueItems.has(queueId);

        const status = String(item.status || '').toLowerCase()
            .replace(/\s+/g, '-');

        const isCalled =
            item.status === APP_CONFIG.QUEUE_STATUS.CALLED;

        const isWaiting =
            item.status === APP_CONFIG.QUEUE_STATUS.WAITING;

        const isFinished = [
            APP_CONFIG.QUEUE_STATUS.COMPLETED,
            APP_CONFIG.QUEUE_STATUS.NO_SHOW,
            APP_CONFIG.QUEUE_STATUS.CANCELLED,
            'Cancelled',
            'cancelled'
        ].includes(item.status);

        const canCancel = isCalled || isWaiting;

        // Show No Show for Waiting and Called, but enable only when Called.
        const showMarkNoShow = isCalled || isWaiting;
        const canMarkNoShow = isCalled;

        const studentName = Utils.escapeHtml(
            item.studentName || item.patientName || 'Student'
        );

        const matricNo = Utils.escapeHtml(
            item.matricNo || 'Not available'
        );

        const serviceName = Utils.escapeHtml(
            item.serviceName || 'General Consultation'
        );

        const consultingRoom = Utils.escapeHtml(
            item.room || 'Not assigned'
        );

        const queueNumber = Utils.escapeHtml(
            item.queueNumber || '---'
        );

        const checkInTime = Utils.escapeHtml(
            Utils.formatTime(item.checkInTime) || 'Today'
        );

        return `
            <article
                class="queue-item ${isExpanded ? 'expanded' : ''} ${isFinished ? 'queue-item-finished' : ''}"
                data-queue-id="${safeId}"
                data-status="${Utils.escapeHtml(status)}"
            >
                <button
                    type="button"
                    class="queue-item-header"
                    data-queue-toggle
                    data-queue-id="${safeId}"
                    aria-expanded="${isExpanded}"
                    aria-controls="${detailsId}"
                >
                    <span class="queue-number">${queueNumber}</span>

                    <span class="queue-student">
                        <span class="queue-student-name">${studentName}</span>
                    </span>

                    <span class="queue-service">${serviceName}</span>

                    <span class="queue-status">
                        ${Utils.getStatusBadge(item.status)}
                    </span>

                    <span class="queue-chevron" aria-hidden="true">
                        <svg width="18" height="18" viewBox="0 0 24 24"
                            fill="none" stroke="currentColor" stroke-width="2">
                            <path d="m6 9 6 6 6-6"/>
                        </svg>
                    </span>
                </button>

                <div
                    class="queue-item-details"
                    id="${detailsId}"
                    ${isExpanded ? '' : 'hidden'}
                >
                    <div class="queue-details-grid">
                        <div class="queue-detail">
                            <span class="queue-detail-label">Matric Number</span>
                            <span class="queue-detail-value">${matricNo}</span>
                        </div>

                        <div class="queue-detail">
                            <span class="queue-detail-label">Consulting Room</span>
                            <span class="queue-detail-value">${consultingRoom}</span>
                        </div>

                        <div class="queue-detail">
                            <span class="queue-detail-label">Check-in Time</span>
                            <span class="queue-detail-value">${checkInTime}</span>
                        </div>
                    </div>

                    <div class="queue-item-actions">
                        ${
                            isFinished
                                ? `<span class="queue-no-actions">No further actions</span>`
                                : `
                                    ${
                                        canCancel
                                            ? `
                                                <button
                                                    type="button"
                                                    class="queue-action-btn queue-action-cancel"
                                                    data-queue-action="cancel"
                                                    data-queue-id="${safeId}"
                                                >
                                                    Cancel
                                                </button>
                                            `
                                            : ''
                                    }

                                    ${
                                        showMarkNoShow
                                            ? `
                                                <button
                                                    type="button"
                                                    class="queue-action-btn queue-action-no-show"
                                                    data-queue-action="no-show"
                                                    data-queue-id="${safeId}"
                                                    ${!canMarkNoShow ? 'disabled' : ''}
                                                    ${!canMarkNoShow ? 'title="Patient must be called first"' : ''}
                                                >
                                                    Mark No Show
                                                </button>
                                            `
                                            : ''
                                    }
                                `
                        }
                    </div>
                </div>
            </article>
        `;
    }).join('');

    if (animate) {
        animateQueueMovement(queueList, previousPositions);
    }
}

// Global direct row triggers
window.qmCallDirect = async (id, queueNum) => {
  if (!isQueuePageActive) return;

  const result = await QueueService.callPatient(id);
  if (!result.success) { Toast.warning(result.message); return; }
  Toast.success(`Calling Ticket ${queueNum}`);
  refreshQueue();
};

window.qmStartDirect = async (id) => {
  if (!isQueuePageActive) return;

  await QueueService.startConsultation(id);
  Toast.success('Consultation session initiated.');
  refreshQueue();
};

window.qmCompleteDirect = async (id) => {
  if (!isQueuePageActive) return;

  await QueueService.completeVisit(id);
  Toast.success('Visit finalized.');
  refreshQueue();
};

window.qmMarkNoShowDirect = async (id) => {
    if (!isQueuePageActive) return;

    const queue = await QueueService.getQueue();

    if (!isQueuePageActive) return;

    const patient = queue.find(q =>
        String(q.id) === String(id) ||
        String(q.publicId) === String(id)
    );

    const canMarkNoShow =
        patient?.status === APP_CONFIG.QUEUE_STATUS.CALLED;

    if (!canMarkNoShow) {
        Toast.warning('Only called patients can be marked as No Show.');
        return;
    }

    const patientId = String(patient.publicId || patient.id);

    Modal.confirm({
        title: 'Mark No Show?',
        message: `Mark ${patient.studentName || 'Student'} (${patient.queueNumber}) as No Show?`,
        confirmText: 'Mark No Show',
        confirmClass: 'btn-danger',

        onConfirm: async () => {
            suppressQueueSocketRefresh = true;

            const result = await QueueService.markNoShow(patientId);

            if (!result.success) {
                suppressQueueSocketRefresh = false;
                Toast.warning(result.message);
                return false;
            }

            Toast.warning(
                `${patient.studentName || 'Student'} marked as No Show.`
            );

            return true;
        },

        onAfterClose: async () => {
            if (!isQueuePageActive) return;

            if (completedQueueTimer) {
                clearTimeout(completedQueueTimer);
                completedQueueTimer = null;
            }

            // Update the existing row without rebuilding the dropdown.
            updateQueueRowStatus(
                patientId,
                APP_CONFIG.QUEUE_STATUS.NO_SHOW
            );

            // Refresh only the active patient console.
            await loadActivePatient();

            // After 2 seconds, animate the patient into History.
            scheduleQueueHistoryMove(patientId);
        }
    });
};

window.qmCancelQueueDirect = async (id) => {
    if (!isQueuePageActive) return;

    const queue = await QueueService.getQueue();

    if (!isQueuePageActive) return;

    const patient = queue.find(q =>
        String(q.id) === String(id) ||
        String(q.publicId) === String(id)
    );

    if (!patient || !['Waiting', 'Called'].includes(patient.status)) {
        Toast.warning('Only waiting or called patients can be cancelled.');
        return;
    }

    const patientId = String(patient.publicId || patient.id);

    const ticketNumber = Utils.escapeHtml(patient.queueNumber || '---');
    const studentName = Utils.escapeHtml(patient.studentName || 'Student');
    const serviceName = Utils.escapeHtml(patient.serviceName || 'General Consultation');

    const statusKey = String(patient.status || '')
        .toLowerCase()
        .replace(/\s+/g, '-');

    Modal.confirm({
        title: `Cancel queue entry ${ticketNumber}?`,
        message: `
            <div class="queue-cancel-content">
                <div class="queue-cancel-warning" id="queue-cancel-warning">
                    <svg width="18" height="18" viewBox="0 0 24 24"
                        fill="none" stroke="#962224" stroke-width="2"
                        stroke-linecap="round" stroke-linejoin="round"
                        aria-hidden="true">
                        <path d="M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z"/>
                        <path d="M12 9v4"/>
                        <path d="M12 17h.01"/>
                    </svg>

                    <span>
                        This removes the patient from the queue and cannot be undone.
                    </span>
                </div>

                <div class="queue-cancel-patient">
                    <span class="queue-cancel-ticket">${ticketNumber}</span>

                    <div class="queue-cancel-patient-info">
                        <strong>${studentName}</strong>
                        <span>${serviceName}</span>
                    </div>

                    <div class="queue-cancel-status" data-status="${statusKey}">
                        ${Utils.getStatusBadge(patient.status)}
                    </div>
                </div>

                <div class="queue-cancel-form">
                    <label class="queue-cancel-label" for="cancellation-reason">
                        Reason for cancellation <span>*</span>
                    </label>

                    <textarea
                        id="cancellation-reason"
                        class="form-control queue-cancel-textarea"
                        rows="3"
                        placeholder="Please explain why this queue entry is being cancelled..."
                        required
                        aria-required="true"
                    ></textarea>

                    <span class="queue-cancel-helper">
                        Cancellation reason is recorded with this queue entry.
                    </span>
                </div>
            </div>
        `,
        confirmText: 'Confirm Cancellation',
        confirmClass: 'btn-danger',

        onConfirm: async () => {
            const reasonInput = document.getElementById('cancellation-reason');
            const reason = reasonInput?.value.trim();

            if (!reason) {
                Toast.warning('Please enter a cancellation reason.');
                reasonInput?.focus();
                return false;
            }

            const confirmBtn = document.getElementById('confirm-modal-action-btn');
            const backdrop = document.getElementById('global-confirm-modal');
            const closeButtons = backdrop.querySelectorAll('[data-modal-close]');

            closeButtons.forEach(button => {
                button.disabled = true;
            });

            confirmBtn.innerHTML = `
                <span class="queue-cancel-spinner"></span>
                Cancelling...
            `;

            try {
                suppressQueueSocketRefresh = true;

                const res = await QueueService.cancelQueue(
                    patientId,
                    reason
                );

                if (res && res.success === false) {
                    suppressQueueSocketRefresh = false;
                    Toast.error(res.message || 'Unable to cancel queue entry.');
                    return false;
                }

                Toast.success('Queue entry cancelled successfully.');

                return true;

            } catch (err) {
                suppressQueueSocketRefresh = false;
                Toast.error(err.message || 'Unable to cancel queue entry.');
                return false;

            } finally {
                closeButtons.forEach(button => {
                    button.disabled = false;
                });

                confirmBtn.innerHTML = 'Confirm Cancellation';
            }
        },

        onAfterClose: async () => {
            if (!isQueuePageActive) return;

            if (completedQueueTimer) {
                clearTimeout(completedQueueTimer);
                completedQueueTimer = null;
            }

            // Change the status without rebuilding the queue.
            updateQueueRowStatus(
                patientId,
                APP_CONFIG.QUEUE_STATUS.CANCELLED
            );

            await loadActivePatient();

            // Preserve the patient's current position.
            // After 2 seconds, scroll only if needed and animate into History.
            scheduleQueueHistoryMove(patientId);
        }
    });

    const backdrop = document.getElementById('global-confirm-modal');
    const dialog = backdrop?.querySelector('.modal');
    const title = backdrop?.querySelector('.modal-title');
    const reasonInput = backdrop?.querySelector('#cancellation-reason');
    const confirmBtn = backdrop?.querySelector('#confirm-modal-action-btn');

    if (!backdrop || !dialog || !reasonInput || !confirmBtn) return;

    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-labelledby', 'queue-cancel-title');
    dialog.setAttribute('aria-describedby', 'queue-cancel-warning');

    if (title) {
        title.id = 'queue-cancel-title';
    }

    backdrop.querySelector('.modal-footer [data-modal-close]')?.remove();

    const closeButton = backdrop.querySelector('.modal-close');

    if (closeButton) {
        closeButton.setAttribute('aria-label', 'Close');
    }

    confirmBtn.disabled = true;

    const updateConfirmState = () => {
        confirmBtn.disabled = !reasonInput.value.trim();
    };

    reasonInput.addEventListener('input', updateConfirmState);

    backdrop.onclick = event => {
        if (
            event.target === backdrop &&
            !reasonInput.value.trim()
        ) {
            Modal.close(backdrop);
        }
    };

    requestAnimationFrame(() => reasonInput.focus());
};
