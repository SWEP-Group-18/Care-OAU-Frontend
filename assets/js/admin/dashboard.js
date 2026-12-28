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
import {attendanceStatus, statusTone} from '../services/doctor-status.js';
import { SyncManager } from '../core/sync-manager.js';
import { socket } from '../core/socket.js';
import { DashboardService } from '../services/dashboard-service.js';

let currentCallerItem = null;
let dashboardRefreshPromise = null;
let dashboardRefreshRequested = false;
let dashboardQueueActionRunning = false;
let dashboardController = null;
let isDashboardActive = false;
let dashboardAppointments = [];
let currentPendingRequestIndex = 0;
let pendingRequestActionRunning = false;
let dashboardPendingRequests = [];
let pendingRequestExitTimer = null;
let showPendingClearedState = false;

let dashboardWorkloadObserver = null;
let dashboardWorkloadSignature = null;


function handleDashboardChange() {
    if (!isDashboardActive) return;

    refreshDashboardData();
}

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

    // Listen for backend dashboard updates.
    socket.off('dashboard:updated', handleDashboardChange);
    socket.on('dashboard:updated', handleDashboardChange);

    refreshDashboardData();
}

export function destroyAdminDashboard() {
    if (!isDashboardActive) return;

    isDashboardActive = false;

    dashboardController?.abort();
    dashboardController = null;

    // Remove dashboard socket listener.
    socket.off('dashboard:updated', handleDashboardChange);

    if (window.quickApproveRequest === quickApproveRequest) {
        delete window.quickApproveRequest;
    }

    if (window.quickRejectRequest === quickRejectRequest) {
        delete window.quickRejectRequest;
    }

    if (pendingRequestExitTimer) {
        window.clearTimeout(pendingRequestExitTimer);
        pendingRequestExitTimer = null;
    }

    showPendingClearedState = false;

    currentCallerItem = null;
    dashboardQueueActionRunning = false;
    dashboardRefreshRequested = false;
    dashboardPendingRequests = [];
    currentPendingRequestIndex = 0;
    pendingRequestActionRunning = false;
    dashboardWorkloadObserver?.disconnect();
    dashboardWorkloadObserver = null;
    dashboardWorkloadSignature = null;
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
                const dashboard = await DashboardService.getAdminDashboard();

                if (!isDashboardActive) return;

                if (!dashboard) {
                    throw new Error('Dashboard data is unavailable.');
                }

                const overview = dashboard.overview || {};

                const appointments = Array.isArray(dashboard.appointments)
                    ? dashboard.appointments
                    : [];

                const doctors = Array.isArray(dashboard.doctors)
                    ? dashboard.doctors
                    : [];

                const activePatient = dashboard.activePatient;

                // 1. Update Metrics
                const pendingRequests = Number(
                    overview.pendingRequests
                ) || 0;

                const approvedToday = Number(
                    overview.approvedToday
                ) || 0;

                const waitingPatients = Number(
                    overview.waitingPatients
                ) || 0;

                const completedVisits = Number(
                    overview.completedToday
                ) || 0;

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

                // 2. Adapt the active patient for the existing caller console.
                const queue = activePatient
                    ? [{
                        publicId: activePatient.publicId,
                        queueNumber: activePatient.queueNumber,
                        studentName: activePatient.student?.name,
                        matricNo: activePatient.student?.matricNumber,
                        room: activePatient.assignedClinic?.consultingRoom,
                        serviceName: activePatient.assignedClinic?.name,
                        status: activePatient.status
                    }]
                    : [];

                updateCallerDisplay(queue);

                // 3. Render Pending Requests
                renderPendingTable(appointments);

                // 4. Render Doctor Workloads
                renderDoctorWorkloads(doctors);

            } catch (err) {
                if (!isDashboardActive) return;

                console.error(
                    '[AdminDashboard] Failed to refresh dashboard:',
                    err
                );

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

    const queueNumber = patient.queueNumber !== undefined &&
        patient.queueNumber !== null
            ? `Q-${String(patient.queueNumber).replace(/^Q-/i, '').padStart(3, '0')}`
            : '---';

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
    const signal = dashboardController.signal;

    const pendingList = document.getElementById('dashboard-requests-list');
    const previousButton = document.getElementById('dashboard-pending-previous');
    const nextButton = document.getElementById('dashboard-pending-next');
    const dotsContainer = document.getElementById('dashboard-pending-dots');

    window.quickApproveRequest = quickApproveRequest;
    window.quickRejectRequest = quickRejectRequest;

    // Handle appointment actions through event delegation.
    if (pendingList) {
        pendingList.addEventListener('click', event => {
            const button = event.target.closest('[data-action]');

            if (!button || button.disabled || pendingRequestActionRunning) return;

            const publicId = button.dataset.publicId;

            if (!publicId) return;

            button.closest('.appointment-actions-menu')?.removeAttribute('open');

            switch (button.dataset.action) {
                case 'approve':
                    quickApproveRequest(publicId);
                    break;

                case 'reject':
                    quickRejectRequest(publicId);
                    break;

                case 'details':
                    quickViewPendingRequest(publicId);
                    break;

                case 'reschedule':
                    quickReschedulePendingRequest(publicId);
                    break;
            }
        }, { signal });
    }

    previousButton?.addEventListener('click', () => {
        if (currentPendingRequestIndex <= 0 || pendingRequestActionRunning) return;

        renderPendingRequestAt(currentPendingRequestIndex - 1, true);
    }, { signal });

    nextButton?.addEventListener('click', () => {
        if (
            currentPendingRequestIndex >= dashboardPendingRequests.length - 1 ||
            pendingRequestActionRunning
        ) return;

        renderPendingRequestAt(currentPendingRequestIndex + 1, true);
    }, { signal });

    dotsContainer?.addEventListener('click', event => {
        const dot = event.target.closest('[data-pending-index]');

        if (!dot || pendingRequestActionRunning) return;

        renderPendingRequestAt(Number(dot.dataset.pendingIndex), true);
    }, { signal });

    // Close appointment menus when clicking outside.
    document.addEventListener('click', event => {
        document.querySelectorAll('.appointment-actions-menu[open]').forEach(menu => {
            if (!menu.contains(event.target)) {
                menu.removeAttribute('open');
            }
        });
    }, { signal });

    // Close appointment menus with Escape.
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;

        document.querySelectorAll('.appointment-actions-menu[open]').forEach(menu => {
            menu.removeAttribute('open');
        });
    }, { signal });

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

function animatePendingRequestRemoval(publicId) {
    const card = [...document.querySelectorAll('.staff-pending-card')].find(
        item => item.dataset.appointmentId === String(publicId)
    );

    if (!card) return Promise.resolve();

    return new Promise(resolve => {
        let finished = false;

        const finish = () => {
            if (finished) return;

            finished = true;
            resolve();
        };

        card.addEventListener('animationend', finish, { once: true });
        card.classList.add('is-removing');

        // Fallback in case the animation event does not fire.
        window.setTimeout(finish, 260);
    });
}

function announcePendingRequestResult(message) {
    const liveRegion = document.getElementById('dashboard-pending-live');

    if (liveRegion) {
        liveRegion.textContent = '';

        // Allow assistive technology to detect the updated announcement.
        window.requestAnimationFrame(() => {
            liveRegion.textContent = message;
        });
    }
}

async function completePendingRequestAction(publicId, action, successMessage) {
    if (!isDashboardActive || pendingRequestActionRunning) return false;

    pendingRequestActionRunning = true;

    const isLastPendingRequest = dashboardPendingRequests.length === 1 &&
    dashboardPendingRequests.some(
        apt => String(apt.publicId || apt.id) === String(publicId)
    );

    try {
        await action();

        showPendingClearedState = isLastPendingRequest;

        if (!isDashboardActive) return false;

        announcePendingRequestResult(successMessage);
        Toast.success(successMessage);

        // Animate the current card out before fetching the updated list.
        await animatePendingRequestRemoval(publicId);

        if (!isDashboardActive) return false;

        await refreshDashboardData();

        return true;

    } catch (err) {
        console.error('[AdminDashboard] Pending request action failed:', err);

        if (isDashboardActive) {
            Toast.error(
                err.message || 'Unable to update appointment request.'
            );
        }

        return false;

    } finally {
        pendingRequestActionRunning = false;
    }
}

function quickApproveRequest(publicId) {
    if (!isDashboardActive || !publicId || pendingRequestActionRunning) return;

    const appointment = dashboardAppointments.find(
        apt => String(apt.publicId || apt.id) === String(publicId)
    );

    const studentName = appointment?.student?.name
        ? decodePendingValue(appointment.student.name)
        : appointment?.studentName
            ? decodePendingValue(appointment.studentName)
            : 'Student';

    Modal.confirm({
        title: 'Approve Appointment Request',
        message: 'Are you sure you want to approve this appointment request?',
        confirmText: 'Approve Request',
        confirmClass: 'btn-success',

        onConfirm: async () => {
            return await completePendingRequestAction(
                publicId,
                () => AppointmentService.approveAppointment(publicId),
                `Approved ${studentName}.`
            );
        }
    });
}

function quickRejectRequest(publicId) {
    if (!isDashboardActive || !publicId || pendingRequestActionRunning) return;

    const appointment = dashboardAppointments.find(
        apt => String(apt.publicId || apt.id) === String(publicId)
    );

    const studentName = appointment?.student?.name
        ? decodePendingValue(appointment.student.name)
        : appointment?.studentName
            ? decodePendingValue(appointment.studentName)
            : 'Student';

    Modal.confirm({
        title: 'Reject Appointment Request',
        message: '<label class="form-label" for="rejection-reason">Reason for rejection</label><textarea id="rejection-reason" class="form-control" rows="3"></textarea>',
        confirmText: 'Reject Request',
        confirmClass: 'btn-danger',

        onConfirm: async () => {
            const reason = document
                .getElementById('rejection-reason')
                ?.value.trim();

            if (!reason) {
                Toast.warning('Please enter a reason.');
                return false;
            }

            return await completePendingRequestAction(
                publicId,
                () => AppointmentService.rejectAppointment(publicId, reason),
                `Rejected ${studentName}.`
            );
        }
    });
}


function quickViewPendingRequest(publicId) {
    if (!isDashboardActive || !publicId) return;

    const appointment = dashboardAppointments.find(
        apt => String(apt.publicId || apt.id) === String(publicId)
    );

    if (!appointment) {
        Toast.error('Unable to find this appointment request.');
        return;
    }

    const studentName = decodePendingValue(
        appointment.student?.name || appointment.studentName || 'Unknown Student'
    );

    const matricNo = decodePendingValue(
        appointment.student?.matricNumber || appointment.matricNo || 'Not available'
    );

    const serviceName = decodePendingValue(
        typeof appointment.service === 'string'
            ? appointment.service
            : appointment.service?.name || appointment.serviceName || 'General Consultation'
    );

    const doctorName = decodePendingValue(
        typeof appointment.doctor === 'string'
            ? appointment.doctor
            : appointment.doctor?.name || appointment.doctorName || 'Medical Officer'
    );

    const timeSlot = decodePendingValue(
        appointment.startTime || appointment.timeSlot || '--'
    );

    const reason = decodePendingValue(
        appointment.reason || 'No symptoms or notes provided.'
    );

    const referralCode = decodePendingValue(
        appointment.referralCode || ''
    );

    Modal.confirm({
        title: 'Appointment Request Details',
        message: `
            <div class="appointment-details-content">
                <p><strong>Student:</strong> ${escape(studentName)}</p>
                <p><strong>Matric Number:</strong> ${escape(matricNo)}</p>
                <p><strong>Service:</strong> ${escape(serviceName)}</p>
                <p><strong>Assigned Doctor:</strong> ${escape(doctorName)}</p>
                <p><strong>Time:</strong> ${escape(timeSlot)}</p>
                <p><strong>Symptoms / Notes:</strong> ${escape(reason)}</p>

                ${referralCode.trim() ? `
                    <p><strong>Referral Code:</strong> ${escape(referralCode)}</p>
                ` : ''}
            </div>
        `,
        confirmText: 'Close',
        confirmClass: 'btn-primary'
    });
}

function quickReschedulePendingRequest(publicId) {
    if (!isDashboardActive || !publicId) return;

    const appointment = dashboardAppointments.find(
        apt => String(apt.publicId || apt.id) === String(publicId)
    );

    if (!appointment) {
        Toast.error('Unable to find this appointment request.');
        return;
    }

    if (typeof window.adminReschedule !== 'function') {
        Toast.warning(
            'Please open Appointment Management to reschedule this request.'
        );
        return;
    }

    window.adminReschedule(
        publicId,
        appointment.appointmentDate,
        appointment.timeSlot
    );
}

function escape(value) {
    return Utils.escapeHtml(String(value ?? ''));
}

function decodePendingValue(value) {
    const text = String(value ?? '');

    try {
        return decodeURIComponent(text.replace(/\+/g, ' '));
    } catch {
        return text;
    }
}

function truncateAtWord(value, maxLength = 80) {
    const text = String(value ?? '').trim();

    if (text.length <= maxLength) {
        return text;
    }

    const truncated = text.slice(0, maxLength);
    const lastSpace = truncated.lastIndexOf(' ');

    return `${truncated.slice(0, lastSpace > 0 ? lastSpace : maxLength)}...`;
}

function getAppointmentDateKey(date) {
    return String(date || '').slice(0, 10);
}

function getAppointmentDateLabel(date) {
    const appointmentDate = new Date(`${date}T00:00:00`);

    return appointmentDate.toLocaleDateString('en-GB', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric'
    });
}

function getPendingDateHeading(date) {
    const appointmentDate = getAppointmentDateKey(date);

    // Get today's date using the clinic's timezone.
    const todayParts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Lagos',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(new Date());

    const todayValues = Object.fromEntries(
        todayParts.map(part => [part.type, part.value])
    );

    const today = [
        todayValues.year,
        todayValues.month,
        todayValues.day
    ].join('-');

    const dateLabel = getAppointmentDateLabel(appointmentDate);

    if (appointmentDate === today) {
        return `Today · ${dateLabel}`;
    }

    if (appointmentDate > today) {
        return `Upcoming · ${dateLabel}`;
    }

    return `Earlier · ${dateLabel}`;
}

function getAppointmentTimeValue(time) {
    const match = String(time || '').match(/(\d{1,2}):(\d{2})\s*(AM|PM)?/i);

    if (!match) return 0;

    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const period = match[3]?.toUpperCase();

    if (period === 'PM' && hours !== 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;

    return (hours * 60) + minutes;
}


function renderPendingAppointmentCard(apt) {
    const id = escape(apt.publicId || apt.id);

    const studentName = decodePendingValue(
        apt.student?.name || apt.studentName || 'Unknown Student'
    );

    const matricNo = decodePendingValue(
        apt.student?.matricNumber || apt.matricNo || 'No matric number'
    );

    const serviceName = decodePendingValue(
        typeof apt.service === 'string'
            ? apt.service
            : apt.service?.name || apt.serviceName || 'General Consultation'
    );

    const doctorName = decodePendingValue(
        typeof apt.doctor === 'string'
            ? apt.doctor
            : apt.doctor?.name || apt.doctorName || 'Medical Officer'
    );

    const [hours, minutes] = String(apt.startTime || apt.timeSlot || '')
        .split(':')
        .map(Number);

    const timeSlot = Number.isFinite(hours) && Number.isFinite(minutes)
        ? `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`
    : '--';

    const reason = decodePendingValue(apt.reason || '');
    const hasReferral = Boolean(apt.referralCode);

    const initials = studentName
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part.charAt(0).toUpperCase())
        .join('');

    return `
        <article
            class="appointment-card status-pending staff-pending-card"
            data-appointment-id="${id}"
        >

            <div class="appointment-card-main">

                <!-- STUDENT INFORMATION -->
                <div class="appointment-card-student">

                    <div class="appointment-avatar">
                        ${escape(initials)}
                    </div>

                    <div class="appointment-student-info">
                        <h4>${escape(studentName)}</h4>

                        <span class="appointment-matric">
                            <svg
                                width="14"
                                height="14"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                stroke-width="2"
                                stroke-linecap="round"
                                stroke-linejoin="round"
                                aria-hidden="true"
                            >
                                <rect x="2" y="5" width="20" height="14" rx="2"/>
                                <circle cx="8" cy="11" r="2"/>
                                <path d="M5 16c.6-1.4 1.8-2 3-2s2.4.6 3 2"/>
                                <path d="M14 10h5"/>
                                <path d="M14 14h3"/>
                            </svg>

                            <span>${escape(matricNo)}</span>
                        </span>
                    </div>

                </div>

                <!-- SERVICE AND APPOINTMENT INFORMATION -->
                <div class="appointment-card-info">

                    <div class="appointment-info-item">
                        <span>Service</span>
                        <strong>${escape(serviceName)}</strong>
                    </div>

                    <div class="appointment-info-item">
                        <span>Assigned Doctor</span>
                        <strong>${escape(doctorName)}</strong>
                    </div>

                    <div class="appointment-info-item">
                        <span>Time</span>
                        <strong>${escape(timeSlot)}</strong>
                    </div>

                    <div class="appointment-referral-column">
                        ${hasReferral ? `
                            <span
                                class="appointment-referral-icon"
                                title="Referral provided"
                            >
                                <svg
                                    viewBox="0 0 24 24"
                                    width="18"
                                    height="18"
                                    fill="none"
                                    stroke="currentColor"
                                    stroke-width="2"
                                    stroke-linecap="round"
                                    stroke-linejoin="round"
                                    aria-hidden="true"
                                >
                                    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/>
                                    <path d="M14 2v4a2 2 0 0 0 2 2h4"/>
                                    <path d="M8 13h8M8 17h5"/>
                                </svg>
                            </span>
                        ` : ''}
                    </div>

                </div>

                <!-- STATUS AND ACTIONS -->
                <div class="appointment-card-right">

                    <div class="appointment-card-actions">

                        <button
                            type="button"
                            class="appointment-action-btn appointment-action-btn-approve"
                            data-action="approve"
                            data-public-id="${id}"
                        >
                            Approve
                        </button>

                        <details class="appointment-actions-menu">
                            <summary
                                aria-label="More appointment actions"
                                title="More actions"
                            ></summary>

                            <div class="appointment-actions-dropdown">

                                <button
                                    type="button"
                                    data-action="reject"
                                    data-public-id="${id}"
                                >
                                    Reject Appointment
                                </button>

                                <button
                                    type="button"
                                    data-action="reschedule"
                                    data-public-id="${id}"
                                >
                                    Reschedule
                                </button>

                                <button
                                    type="button"
                                    data-action="details"
                                    data-public-id="${id}"
                                >
                                    View Details
                                </button>

                            </div>
                        </details>

                    </div>

                </div>

            </div>

            <!-- SYMPTOMS / NOTES -->
            ${reason.trim() ? `
                <div
                    class="appointment-card-notes"
                    aria-label="Symptoms / Notes: ${escape(reason)}"
                >
                    <strong>Symptoms / Notes:</strong>

                    <span
                        class="notes-text"
                        title="${escape(reason)}"
                    >${escape(truncateAtWord(reason, 80))}</span>
                </div>
            ` : ''}

        </article>
    `;
}


function renderPendingTable(appointments) {
    const pendingList = document.getElementById('dashboard-requests-list');
    const pendingCount = document.getElementById('dashboard-pending-count');
    const pendingSubtitle = document.getElementById('dashboard-pending-subtitle');
    const pendingFooter = document.getElementById('dashboard-pending-footer');
    const pendingStepper = document.getElementById('dashboard-pending-stepper');
    const footerLink = document.getElementById('dashboard-pending-all-link');

    if (!pendingList) return;

    const pendingPanel = pendingList.closest('.staff-pending-requests');
    const pendingHeader = pendingPanel?.querySelector('.staff-pending-header');

    // Move the existing View All link into the header.
    if (
        footerLink &&
        pendingHeader &&
        footerLink.parentElement !== pendingHeader
    ) {
        pendingHeader.appendChild(footerLink);
    }

    const previousPublicId = dashboardPendingRequests[currentPendingRequestIndex]
        ? String(
            dashboardPendingRequests[currentPendingRequestIndex].publicId ||
            dashboardPendingRequests[currentPendingRequestIndex].id
        )
        : null;

    dashboardAppointments = appointments;

    dashboardPendingRequests = appointments
        .filter(apt =>
            ['pending', 'pending_approval'].includes(
                String(apt.status || '').toLowerCase()
            )
        )
        .sort((a, b) => {
            const dateComparison = getAppointmentDateKey(a.appointmentDate)
                .localeCompare(getAppointmentDateKey(b.appointmentDate));

            if (dateComparison !== 0) return dateComparison;

            return getAppointmentTimeValue(a.timeSlot) -
                getAppointmentTimeValue(b.timeSlot);
        });

    const total = dashboardPendingRequests.length;

    if (pendingCount) {
        pendingCount.textContent = total;
    }

    if (footerLink) {
        footerLink.href = 'appointments.html?status=pending';
    }

    // Hide the section immediately if there are no requests on initial load.
    if (!total) {
        currentPendingRequestIndex = 0;

        if (!showPendingClearedState) {
            if (pendingPanel) pendingPanel.hidden = true;
            return;
        }

        // Show a brief confirmation after the last request is handled.
        showPendingClearedState = false;

        if (pendingPanel) {
            pendingPanel.hidden = false;
            pendingPanel.classList.remove('is-hiding');
        }

        if (pendingSubtitle) {
            pendingSubtitle.textContent =
                'Your appointment review queue is clear.';
        }

        if (footerLink) footerLink.hidden = true;

        pendingList.innerHTML = `
            <div class="staff-pending-empty">
                <strong>You're all caught up!</strong>
                <span>No appointment requests are pending.</span>
            </div>
        `;

        if (pendingStepper) pendingStepper.hidden = true;
        if (pendingFooter) pendingFooter.hidden = true;

        // Allow the admin to see the confirmation before removing the section.
        pendingRequestExitTimer = window.setTimeout(() => {
            if (!isDashboardActive || !pendingPanel) return;

            pendingPanel.classList.add('is-hiding');

            pendingRequestExitTimer = window.setTimeout(() => {
                pendingPanel.hidden = true;
                pendingPanel.classList.remove('is-hiding');
                pendingRequestExitTimer = null;
            }, 400);

        }, 3000);

        return;
    }

    // Requests are available again. Cancel any pending exit animation.
    if (pendingRequestExitTimer) {
        window.clearTimeout(pendingRequestExitTimer);
        pendingRequestExitTimer = null;
    }

    showPendingClearedState = false;

    if (pendingPanel) {
        pendingPanel.hidden = false;
        pendingPanel.classList.remove('is-hiding');
    }

    if (pendingSubtitle) {
        pendingSubtitle.textContent =
            'Review incoming appointment requests and take action when needed.';
    }

    let animateNextRequest = false;

    if (previousPublicId) {
        const preservedIndex = dashboardPendingRequests.findIndex(
            apt => String(apt.publicId || apt.id) === previousPublicId
        );

        if (preservedIndex >= 0) {
            currentPendingRequestIndex = preservedIndex;
        } else {
            animateNextRequest = true;

            currentPendingRequestIndex = Math.min(
                currentPendingRequestIndex,
                total - 1
            );
        }
    } else {
        currentPendingRequestIndex = Math.min(
            currentPendingRequestIndex,
            total - 1
        );
    }

    if (pendingStepper) pendingStepper.hidden = false;
    if (pendingFooter) pendingFooter.hidden = false;

    if (footerLink) {
        footerLink.hidden = false;
        footerLink.textContent =
            `View all ${total === 1 ? 'request' : 'requests'}`;
    }

    renderPendingRequestAt(currentPendingRequestIndex, animateNextRequest);
}

function renderPendingRequestAt(index, animate = false) {
    const pendingList = document.getElementById('dashboard-requests-list');
    const pendingPosition = document.getElementById('dashboard-pending-position');
    const previousButton = document.getElementById('dashboard-pending-previous');
    const nextButton = document.getElementById('dashboard-pending-next');
    const dateHeading = document.getElementById('dashboard-pending-date-heading');
    const dotsContainer = document.getElementById('dashboard-pending-dots');

    if (!pendingList || !dashboardPendingRequests.length) return;

    const total = dashboardPendingRequests.length;

    currentPendingRequestIndex = Math.max(
        0,
        Math.min(Number(index) || 0, total - 1)
    );

    // Close any open three-dot menu before replacing the card.
    pendingList.querySelectorAll('.appointment-actions-menu[open]')
        .forEach(menu => menu.removeAttribute('open'));

    const currentAppointment =
        dashboardPendingRequests[currentPendingRequestIndex];

    // Update the date heading for the currently selected request.
    if (dateHeading) {
        dateHeading.textContent = getPendingDateHeading(
            currentAppointment.appointmentDate
        );

        dateHeading.classList.remove('is-entering');

        if (animate) {
            void dateHeading.offsetWidth;
            dateHeading.classList.add('is-entering');
        }
    }

    // Render the selected appointment card.
    pendingList.innerHTML = `
        <div class="appointment-date-cards">
            ${renderPendingAppointmentCard(currentAppointment)}
        </div>
    `;

    if (animate) {
        pendingList.querySelector('.staff-pending-card')
            ?.classList.add('is-entering');
    }

    // Update position text.
    if (pendingPosition) {
        pendingPosition.innerHTML =
            `<strong>${currentPendingRequestIndex + 1}</strong> of ${total}`;
    }

    // Update previous and next button states.
    if (previousButton) {
        previousButton.disabled = currentPendingRequestIndex === 0;
    }

    if (nextButton) {
        nextButton.disabled = currentPendingRequestIndex === total - 1;
    }

    // Render navigation dots only when there are eight or fewer requests.
    if (dotsContainer) {
        dotsContainer.hidden = total > 8;

        if (total <= 8) {
            dotsContainer.innerHTML = dashboardPendingRequests
                .map((apt, dotIndex) => `
                    <button
                        type="button"
                        class="staff-pending-dot ${dotIndex === currentPendingRequestIndex ? 'is-active' : ''}"
                        data-pending-index="${dotIndex}"
                        aria-label="Go to request ${dotIndex + 1}"
                        aria-current="${dotIndex === currentPendingRequestIndex ? 'step' : 'false'}"
                    ></button>
                `)
                .join('');
        } else {
            dotsContainer.innerHTML = '';
        }
    }

    // Animate navigation controls when moving between requests.
    if (animate) {
        previousButton?.classList.add('is-entering');
        nextButton?.classList.add('is-entering');
        dotsContainer?.classList.add('is-entering');
    } else {
        previousButton?.classList.remove('is-entering');
        nextButton?.classList.remove('is-entering');
        dotsContainer?.classList.remove('is-entering');
    }
}

function formatPendingRequestDate(date, time) {
    if (!date) return 'Date unavailable';

    const dateParts = String(date).slice(0, 10).split('-').map(Number);

    if (
        dateParts.length !== 3 ||
        dateParts.some(value => !Number.isFinite(value))
    ) {
        return 'Date unavailable';
    }

    const [year, month, day] = dateParts;
    const appointmentDate = new Date(year, month - 1, day);

    if (Number.isNaN(appointmentDate.getTime())) {
        return 'Date unavailable';
    }

    const minutes = getAppointmentTimeValue(time);
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;

    appointmentDate.setHours(hours, remainingMinutes, 0, 0);

    return new Intl.DateTimeFormat('en-GB', {
        weekday: 'short',
        day: '2-digit',
        month: 'short',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    }).format(appointmentDate).replace(',', ' ·');
}



/* =========================================
   PHYSICIAN DUTY WORKLOADS
========================================= */


function getDoctorWorkload(doc) {
    const booked = Math.max(
        0,
        Number(doc.dailyCapacity?.booked) || 0
    );

    const capacity = Math.max(
        0,
        Number(doc.dailyCapacity?.total) || 0
    );

    const remaining = Math.max(
        0,
        Number(doc.dailyCapacity?.remaining) || 0
    );

    const percentage = capacity > 0
        ? Math.min(100, Math.round((booked / capacity) * 100))
        : 0;

    const percentageText = `${percentage}%`;

    const status = attendanceStatus(doc);

    return {
        booked,
        capacity,
        remaining,
        percentage,
        percentageText,
        status,
        statusClass: `is-${statusTone(status)}`,
        progressClass: percentage >= 100
            ? 'is-full'
            : percentage >= 75
                ? 'is-high'
                : ''
    };
}



function getDoctorInitials(name) {
    const cleanName = String(name || '')
        .replace(/^Dr\.?\s*/i, '')
        .trim();

    const parts = cleanName.split(/\s+/).filter(Boolean);

    if (parts.length === 0) return 'DR';

    return parts
        .slice(0, 2)
        .map(part => part.charAt(0).toUpperCase())
        .join('');
}

function renderDoctorWorkloads(doctors) {
    const container = document.getElementById('dashboard-doctor-workloads');
    const summary = document.getElementById('dashboard-workload-summary');

    if (!container) return;

    const doctorsToday = Array.isArray(doctors) ? doctors : [];

    const workloadSignature = JSON.stringify(
        doctorsToday.map(doc => ({
            id: doc.publicId || doc.id || doc.name,
            booked: doc.dailyCapacity?.booked,
            total: doc.dailyCapacity?.total,
            remaining: doc.dailyCapacity?.remaining,
            status: doc.status,
            attendanceStatus: doc.attendanceStatus
        }))
    );

    // Skip identical workload data to prevent replaying animations.
    if (workloadSignature === dashboardWorkloadSignature) {
        return;
    }

    dashboardWorkloadSignature = workloadSignature;

    if (doctorsToday.length === 0) {
        if (summary) summary.textContent = '';

        container.innerHTML = `
            <div class="dashboard-workload-empty">
                No doctors are scheduled today.
            </div>
        `;

        return;
    }

    const workloads = doctorsToday.map(doc => ({
        doc,
        workload: getDoctorWorkload(doc)
    }));

    const busyCount = workloads.filter(
        item => item.workload.status === 'Busy'
    ).length;

    const fullCount = workloads.filter(
        item => item.workload.status === 'Full'
    ).length;

    const summaryParts = [
        `${workloads.length} ${workloads.length === 1 ? 'doctor' : 'doctors'} scheduled today`
    ];

    if (busyCount > 0) {
        summaryParts.push(`${busyCount} busy`);
    }

    if (fullCount > 0) {
        summaryParts.push(`${fullCount} full`);
    }

    if (summary) {
        summary.textContent = summaryParts.join(' · ');
    }

    container.innerHTML = `
        <div class="dashboard-workload-grid">
            ${workloads.map(({ doc, workload }) => {
                const serviceName = typeof doc.service === 'string'
                    ? doc.service
                    : doc.service?.name;

                const service = Utils.escapeHtml(
                    serviceName ||
                    doc.serviceName ||
                    doc.specialization ||
                    'General Medical Consultation'
                );

                const name = Utils.escapeHtml(
                    doc.name || 'Unnamed Doctor'
                );

                const initials = Utils.escapeHtml(
                    getDoctorInitials(doc.name)
                );

                const safeTitle = Utils.escapeHtml(
                    doc.name || 'Unnamed Doctor'
                );

                const safeServiceTitle = service;

                return `
                    <article class="dashboard-workload-card">

                        <div class="dashboard-workload-identity">

                            <div
                                class="dashboard-workload-avatar"
                                role="img"
                                aria-label="${name} initials"
                            >
                                ${initials}
                            </div>

                            <div class="dashboard-workload-doctor-info">
                                <span
                                    class="dashboard-workload-doctor-name"
                                    title="${safeTitle}"
                                >
                                    ${name}
                                </span>

                                <span
                                    class="dashboard-workload-service"
                                    title="${safeServiceTitle}"
                                >
                                    ${service}
                                </span>
                            </div>

                            <span class="dashboard-workload-status ${workload.statusClass}">
                                ${workload.status}
                            </span>

                        </div>

                        <div
                            class="dashboard-workload-progress"
                            role="img"
                            aria-label="${workload.percentage} percent booked"
                        >
                            <span
                                class="dashboard-workload-progress-fill ${workload.progressClass}"
                                data-width="${workload.percentage}%"
                            ></span>
                        </div>

                        <div class="dashboard-workload-meta">
                            <span>
                                <strong class="dashboard-workload-booked">${workload.booked}</strong>
                                of ${workload.capacity} booked
                            </span>

                            <span class="dashboard-workload-percentage">
                                ${workload.percentageText}
                            </span>
                        </div>

                    </article>
                `;
            }).join('')}
        </div>
    `;

    // Animate progress bars after the cards have been rendered.
    // Disconnect the previous observer before creating another one.
    dashboardWorkloadObserver?.disconnect();

    dashboardWorkloadObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            const bars = entry.target.querySelectorAll(
                '.dashboard-workload-progress-fill'
            );

            if (entry.isIntersecting) {
                bars.forEach(bar => {
                    bar.style.width = bar.dataset.width;
                });
            } else {
                bars.forEach(bar => {
                    bar.style.width = '0';
                });
            }
        });
    }, {
        threshold: 0.3
    });

    dashboardWorkloadObserver.observe(container);
}
