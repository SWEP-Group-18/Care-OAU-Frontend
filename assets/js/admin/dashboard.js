import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Admin / Staff Dashboard Logic
 * Displays clinic operational metrics, manages the patient calling console,
 * and facilitates rapid triage approvals and doctor capacity monitoring.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { QueueService } from '../services/queue-service.js';
import { AppointmentService } from '../services/appointment-service.js';
import { DoctorService } from '../services/doctor-service.js';
import { Toast } from '../components/toast.js';
import { Modal } from '../components/modal.js';
import { Utils } from '../core/utils.js';
import { INITIAL_APPOINTMENTS, INITIAL_QUEUE, INITIAL_SERVICES } from '../data/mock-data.js';
import { SyncManager } from '../core/sync-manager.js';
import { socket } from '../core/socket.js';

let currentCallerItem = null;
let dashboardRefreshPromise = null;
let dashboardRefreshRequested = false;
let dashboardQueueActionRunning = false;
let adminDashboardPoller = null;
let dashboardController = null;
let isDashboardActive = false;

export function initializeAdminDashboard() {
    if (!Navigation.requireAuth('admin')) return;
    if (isDashboardActive) return;

    isDashboardActive = true;
    dashboardController = new AbortController();

    DoctorService.purgeLegacyDemoDoctors();

    let user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);

    if (!user || user.role !== 'admin') {
        if (APP_CONFIG.USE_MOCK_DATA) {
            user = {
                id: 'staff_adm_001',
                name: 'Dr. T. A. Babalola',
                staffId: 'STAFF/MED/002',
                role: 'admin',
                department: 'Health Centre Administration'
            };

            Storage.set(APP_CONFIG.STORAGE_KEYS.AUTH_USER, user);
        } else {
            window.location.href = 'login.html';
            return;
        }
    }

    if (APP_CONFIG.USE_MOCK_DATA) {
        if (!Storage.get(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS)) {
            Storage.set(APP_CONFIG.STORAGE_KEYS.APPOINTMENTS, INITIAL_APPOINTMENTS);
        }

        if (!Storage.get(APP_CONFIG.STORAGE_KEYS.QUEUE)) {
            Storage.set(APP_CONFIG.STORAGE_KEYS.QUEUE, INITIAL_QUEUE);
        }

        if (!Storage.get(APP_CONFIG.STORAGE_KEYS.SERVICES)) {
            Storage.set(APP_CONFIG.STORAGE_KEYS.SERVICES, INITIAL_SERVICES);
        }
    }

    const greeting = document.getElementById('admin-welcome-name');

    if (greeting) {
        greeting.textContent = `Welcome, ${user.name}.`;
    }

    setupCallerControls();
    setupDashboardActions();

    // Listen for backend queue changes.
    socket.off('queue:created', handleDashboardQueueChange);
    socket.off('queue:updated', handleDashboardQueueChange);

    socket.on('queue:created', handleDashboardQueueChange);
    socket.on('queue:updated', handleDashboardQueueChange);

    refreshDashboardData();

    adminDashboardPoller = SyncManager.createPoller({
        name: 'admin-dashboard-sync',
        interval: 10000,
        fetchFn: refreshDashboardData,
        immediate: false
    });

    adminDashboardPoller.start();
}

export function destroyAdminDashboard() {
    if (!isDashboardActive) return;

    isDashboardActive = false;

    dashboardController?.abort();
    dashboardController = null;

    socket.off('queue:created', handleDashboardQueueChange);
    socket.off('queue:updated', handleDashboardQueueChange);

    if (adminDashboardPoller) {
        adminDashboardPoller.stop();
        adminDashboardPoller = null;
    }

    if (window.quickApproveRequest === quickApproveRequest) {
        delete window.quickApproveRequest;
    }

    if (window.quickRejectRequest === quickRejectRequest) {
        delete window.quickRejectRequest;
    }

    currentCallerItem = null;
    dashboardQueueActionRunning = false;
    dashboardRefreshRequested = false;
}

function handleDashboardQueueChange(data) {
    if (!isDashboardActive) return;
    if (!data?.queue) return;

    refreshDashboardData();
}

function updateStatCardState(cardId, value, needsAttention = false) {
    const card = document.getElementById(cardId);
    const number = card?.querySelector('.stat-val');

    if (!card || !number) return;

    const isZero = Number(value) === 0;

    number.classList.toggle('is-zero', isZero);
    card.classList.toggle('needs-attention', needsAttention && !isZero);
}


async function refreshDashboardData() {
    if (!isDashboardActive) return;

    dashboardRefreshRequested = true;

    if (dashboardRefreshPromise) {
        return dashboardRefreshPromise;
    }

    dashboardRefreshPromise = (async () => {
        while (dashboardRefreshRequested && isDashboardActive) {
            dashboardRefreshRequested = false;

            try {
                const [appointments, queue, doctors] = await Promise.all([
                    AppointmentService.getAllAppointments(),
                    QueueService.getQueue(),
                    DoctorService.getAllDoctors()
                ]);

                if (!isDashboardActive) return;

                // 1. Calculate Metrics
                const pendingRequests = appointments.filter(
                    a => a.status === APP_CONFIG.APPOINTMENT_STATUS.PENDING
                ).length;

                const approvedToday = appointments.filter(
                    a =>
                        a.status === APP_CONFIG.APPOINTMENT_STATUS.APPROVED &&
                        a.appointmentDate === Utils.getTodayDateString()
                ).length;

                const waitingPatients = queue.filter(
                    q => q.status === APP_CONFIG.QUEUE_STATUS.WAITING
                ).length;

                const completedVisits = queue.filter(
                    q => q.status === APP_CONFIG.QUEUE_STATUS.COMPLETED
                ).length;

                const elPending = document.getElementById('stat-pending-requests');
                const elApproved = document.getElementById('stat-approved-today');
                const elWaiting = document.getElementById('stat-waiting-queue');
                const elCompleted = document.getElementById('stat-completed-visits');

                if (elPending) elPending.textContent = pendingRequests;
                if (elApproved) elApproved.textContent = approvedToday;
                if (elWaiting) elWaiting.textContent = waitingPatients;
                if (elCompleted) elCompleted.textContent = completedVisits;

                updateStatCardState('stat-card-pending', pendingRequests, true);
                updateStatCardState('stat-card-approved', approvedToday);
                updateStatCardState('stat-card-waiting', waitingPatients);
                updateStatCardState('stat-card-completed', completedVisits);

                // 2. Update Caller Console
                updateCallerDisplay(queue);

                // 3. Render Pending Requests Table
                renderPendingTable(appointments);

                // 4. Render Doctor Workloads
                renderDoctorWorkloads(doctors);

            } catch (err) {
                if (!isDashboardActive) return;

                console.error('[AdminDashboard] Failed to refresh dashboard:', err);
                Toast.error('Unable to refresh dashboard data.');
            }
        }
    })();

    try {
        await dashboardRefreshPromise;
    } finally {
        dashboardRefreshPromise = null;
    }
}

function updateCallerDisplay(queue) {
    const normalizedStatus = status =>
        String(status || '').toLowerCase().replace(/[\s-]+/g, '_');

    const isCalledStatus = status =>
        normalizedStatus(status) === 'called';

    const isInProgressStatus = status => {
        const value = normalizedStatus(status);

        return value === 'in_consultation' || value === 'in_progress';
    };

    // Find the patient currently in consultation first,
    // otherwise find the patient who has been called.
    currentCallerItem =
        queue.find(q => isInProgressStatus(q.status)) ||
        queue.find(q => isCalledStatus(q.status)) ||
        null;

    const elNum = document.getElementById('caller-ticket-number');
    const elName = document.getElementById('caller-patient-name');
    const elInfo = document.getElementById('caller-service-info-text');

    const btnCallNext = document.getElementById('btn-call-next');
    const btnStart = document.getElementById('btn-start-consult');
    const btnComplete = document.getElementById('btn-complete-visit');

    if (!currentCallerItem) {
        updateDashboardConsoleText(
            elNum,
            '---',
            'ticket-number-update'
        );

        if (elNum) {
            elNum.classList.add('ticket-empty');
        }

        updateDashboardConsoleText(
            elName,
            'No patient currently called',
            'console-details-enter'
        );

        updateDashboardConsoleText(
            elInfo,
            'Consulting Room · Service',
            'console-details-enter'
        );

        if (btnCallNext) {
            btnCallNext.disabled = dashboardQueueActionRunning;
        }

        if (btnStart) btnStart.disabled = true;
        if (btnComplete) btnComplete.disabled = true;

        return;
    }

    const patient = currentCallerItem;

    const isCalled = isCalledStatus(patient.status);
    const isInProgress = isInProgressStatus(patient.status);

    const studentName =
        patient.studentName || patient.patientName || 'Student';

    const matricNo =
        patient.matricNo || 'Not available';

    const queueNumber =
        patient.queueNumber || '---';

    const room =
        patient.room || patient.consultingRoom || 'Consulting Room';

    const serviceName =
        patient.serviceName || 'Service';

    // Abbreviate middle names while keeping the first and last names.
    const nameParts = String(studentName).trim().split(/\s+/);

    const displayName = nameParts.length > 2
        ? [
            nameParts[0],
            ...nameParts.slice(1, -1).map(name => `${name.charAt(0)}.`),
            nameParts[nameParts.length - 1]
        ].join(' ')
        : String(studentName).trim();

    updateDashboardConsoleText(
        elNum,
        queueNumber,
        'ticket-number-update'
    );

    if (elNum) {
        elNum.classList.remove('ticket-empty');
    }

    // Keep the name and matric number in separate elements.
    if (elName) {
        const currentName = elName.querySelector('.caller-student-name');
        const currentMatric = elName.querySelector('.caller-student-matric');

        if (
            !currentName ||
            !currentMatric ||
            currentName.textContent !== displayName ||
            currentMatric.textContent !== `(${matricNo})`
        ) {
            elName.replaceChildren();

            const nameElement = document.createElement('span');
            nameElement.className = 'caller-student-name';
            nameElement.textContent = displayName;

            const matricElement = document.createElement('span');
            matricElement.className = 'caller-student-matric';
            matricElement.textContent = matricNo;

            elName.append(nameElement, matricElement);

            elName.classList.remove('console-details-enter');

            // Force reflow so the animation can restart.
            void elName.offsetWidth;

            elName.classList.add('console-details-enter');
        }
    }

    updateDashboardConsoleText(
        elInfo,
        `${room} · ${serviceName}`,
        'console-details-enter'
    );

    // Button states follow the actual queue status.
    if (btnCallNext) {
        btnCallNext.disabled = true;
    }

    if (btnStart) {
        btnStart.disabled = dashboardQueueActionRunning || !isCalled;
    }

    if (btnComplete) {
        btnComplete.disabled = dashboardQueueActionRunning || !isInProgress;
    }
}

function updateDashboardConsoleText(element, value, animationClass) {
    if (!element) return;

    const nextValue = String(value ?? '');

    if (element.textContent === nextValue) return;

    element.textContent = nextValue;

    if (!animationClass) return;

    element.classList.remove(
        'ticket-number-update',
        'console-ticket-enter',
        'console-details-enter'
    );

    // Force reflow so the animation can restart.
    void element.offsetWidth;

    element.classList.add(animationClass);
}

function setupCallerControls() {
    const signal = dashboardController.signal;

    const btnCallNext = document.getElementById('btn-call-next');
    const btnStart = document.getElementById('btn-start-consult');
    const btnComplete = document.getElementById('btn-complete-visit');
    const btnNoShow = document.getElementById('btn-mark-noshow');

    // Call next patient
    if (btnCallNext) {
        btnCallNext.addEventListener('click', async () => {
            if (currentCallerItem || dashboardQueueActionRunning) return;

            await runDashboardQueueAction(
                () => QueueService.callNextPatient(),
                result => {
                    const patient = result.patient;

                    return `Now Calling Ticket ${patient?.queueNumber || '---'}: ${patient?.studentName || patient?.patientName || 'Student'}`;
                }
            );
        }, { signal });
    }

    // Start consultation
    if (btnStart) {
        btnStart.addEventListener('click', async () => {
            if (!currentCallerItem || dashboardQueueActionRunning) return;

            const patient = currentCallerItem;
            const patientId = String(patient.publicId || patient.id || '');

            if (!patientId) {
                Toast.error('Unable to identify this queue patient.');
                return;
            }

            await runDashboardQueueAction(
                () => QueueService.startConsultation(patientId),
                `Consultation started for ${patient.studentName || patient.patientName || 'Student'}.`
            );
        }, { signal });
    }

    // Complete visit
    if (btnComplete) {
        btnComplete.addEventListener('click', async () => {
            if (!currentCallerItem || dashboardQueueActionRunning) return;

            const patient = currentCallerItem;
            const patientId = String(patient.publicId || patient.id || '');

            if (!patientId) {
                Toast.error('Unable to identify this queue patient.');
                return;
            }

            await runDashboardQueueAction(
                () => QueueService.completeVisit(patientId),
                `Consultation completed for ${patient.studentName || patient.patientName || 'Student'} (${patient.queueNumber || '---'}).`
            );
        }, { signal });
    }

    // Mark No Show
    if (btnNoShow) {
        btnNoShow.addEventListener('click', () => {
            if (!currentCallerItem || dashboardQueueActionRunning) return;

            const patient = currentCallerItem;

            if (normalizedDashboardQueueStatus(patient.status) !== 'called') {
                return;
            }

            const patientId = String(patient.publicId || patient.id || '');

            if (!patientId) {
                Toast.error('Unable to identify this queue patient.');
                return;
            }

            Modal.confirm({
                title: 'Mark No Show?',
                message: `Mark ${patient.studentName || patient.patientName || 'Student'} (${patient.queueNumber || '---'}) as No Show?`,
                confirmText: 'Mark No Show',
                confirmClass: 'btn-danger',

                onConfirm: async () => {
                    return await runDashboardQueueAction(
                        () => QueueService.markNoShow(patientId),
                        `${patient.studentName || patient.patientName || 'Student'} marked as No Show.`
                    );
                }
            });
        }, { signal });
    }
}

function setupDashboardActions() {
  window.quickApproveRequest = quickApproveRequest;
  window.quickRejectRequest = quickRejectRequest;

  window.addEventListener('storage', handleDashboardStorage, {
    signal: dashboardController.signal
  });
}

async function runDashboardQueueAction(action, successMessage) {
    if (!isDashboardActive || dashboardQueueActionRunning) {
        return false;
    }

    dashboardQueueActionRunning = true;

    updateCallerDisplay(
        currentCallerItem ? [currentCallerItem] : []
    );

    try {
        const result = await action();

        if (!isDashboardActive) return false;

        if (!result || result.success === false) {
            Toast.warning(
                result?.message || 'Unable to complete this queue action.'
            );

            return false;
        }

        Toast.success(
            typeof successMessage === 'function'
                ? successMessage(result)
                : successMessage
        );

        return true;

    } catch (err) {
        console.error('[AdminDashboard] Queue action failed:', err);

        if (isDashboardActive) {
            Toast.error(err.message || 'Unable to complete this queue action.');
        }

        return false;

    } finally {
        dashboardQueueActionRunning = false;

        if (isDashboardActive) {
            await refreshDashboardData();
        }
    }
}

function normalizedDashboardQueueStatus(status) {
    return String(status || '')
        .toLowerCase()
        .replace(/[\s-]+/g, '_');
}

function handleDashboardStorage(event) {
  if (event.key?.startsWith('care_oau_')) {
    refreshDashboardData();
  }
}

function quickApproveRequest(id) {
  if (!isDashboardActive) return;

  Modal.confirm({
    title: 'Approve Appointment Request',
    message: 'Are you sure you want to approve this appointment request?',
    confirmText: 'Approve Request',
    confirmClass: 'btn-success',
    onConfirm: async () => {
      await AppointmentService.approveAppointment(id);

      if (!isDashboardActive) return;

      Toast.success('Appointment request approved! Ready for patient check-in.');
      refreshDashboardData();
    }
  });
}

function quickRejectRequest(id) {
  if (!isDashboardActive) return;

  Modal.confirm({
    title: 'Reject Appointment Request',
    message: '<label class="form-label" for="rejection-reason">Reason for rejection</label><textarea id="rejection-reason" class="form-control" rows="3"></textarea>',
    confirmText: 'Reject Request',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      const reason = document.getElementById('rejection-reason').value.trim();

      if (!reason) {
        Toast.warning('Please enter a reason.');
        return false;
      }

      await AppointmentService.rejectAppointment(id, reason);

      if (!isDashboardActive) return;

      Toast.warning('Appointment request rejected.');
      refreshDashboardData();
    }
  });
}

function renderPendingTable(appointments) {
  const tbody = document.getElementById('dashboard-requests-tbody');
  if (!tbody) return;

  const pendingList = appointments.filter(a => a.status === APP_CONFIG.APPOINTMENT_STATUS.PENDING);

  if (pendingList.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="3" style="text-align: center; padding: var(--space-6);">
          <p class="text-xs text-muted">No pending triage requests at this moment.</p>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = pendingList.slice(0, 5).map(apt => `
    <tr>
      <td>
        <div class="text-sm text-bold text-navy">${Utils.escapeHtml(apt.studentName)}</div>
        <div class="text-xs text-muted">${Utils.escapeHtml(apt.matricNo)}</div>
      </td>
      <td>
        <div class="text-xs text-teal text-semibold">${Utils.escapeHtml(apt.serviceName)}</div>
        <div class="text-xs text-secondary">${Utils.formatDate(apt.appointmentDate)}  -  ${apt.timeSlot}</div>
      </td>
      <td style="text-align: right;">
        <div style="display: inline-flex; gap: 6px; align-items: center;">
          <button type="button" class="btn btn-approve btn-sm" onclick="window.quickApproveRequest('${apt.id}')" title="Approve patient appointment">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="20 6 9 17 4 12"></polyline>
            </svg>
            Approve
          </button>
          <button type="button" class="btn btn-outline-danger btn-sm" onclick="window.quickRejectRequest('${apt.id}')">
            Reject
          </button>
        </div>
      </td>
    </tr>
  `).join('');
}

function renderDoctorWorkloads(doctors) {
  const container = document.getElementById('dashboard-doctor-workloads');
  if (!container) return;

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const todayName = dayNames[new Date().getDay()];

  const doctorsToday = doctors.filter(d => (d.workingDays || []).includes(todayName));

  if (doctorsToday.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: var(--space-6) 0;">
        <p class="text-xs text-muted">No doctors rostered for duty today (${todayName}).</p>
      </div>
    `;
    return;
  }

  container.innerHTML = `
    <div style="display: flex; flex-direction: column; gap: var(--space-3);">
      ${doctorsToday.map(doc => {
        const isFull = (doc.currentLoad || 0) >= (doc.dailyCapacity || 25);
        const capacityPct = Math.min(100, Math.round(((doc.currentLoad || 0) / (doc.dailyCapacity || 25)) * 100));

        return `
          <div style="padding: 10px; border: 1px solid var(--color-divider); border-radius: var(--radius-md); background: ${isFull ? '#FFFBEB' : 'transparent'};">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
              <div>
                <span class="text-sm text-bold text-navy">${Utils.escapeHtml(doc.name)}</span>
                <span class="text-xs text-muted"> (${Utils.escapeHtml(doc.specialization)})</span>
              </div>
              <span class="badge ${isFull ? 'badge-danger' : 'badge-mint'}" style="font-size: 11px;">
                ${doc.currentLoad || 0} / ${doc.dailyCapacity} Booked
              </span>
            </div>
            <div class="capacity-bar" style="margin-top: 6px;">
              <div class="capacity-fill ${isFull ? 'full' : (capacityPct >= 75 ? 'high' : '')}" style="width: ${capacityPct}%;"></div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}
