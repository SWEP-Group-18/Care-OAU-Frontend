import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Student Queue Tracking Logic
 * Renders real-time queue ticket monitor, position ahead, currently serving,
 * and hospital check-in demo triggers.
 */

import { QueueService } from '../services/queue-service.js';
import { AppointmentService } from '../services/appointment-service.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Toast } from '../components/toast.js';
import { socket } from '../core/socket.js';

let isQueuePageActive = false;
let queueLoadVersion = 0;
let refreshButton = null;

export async function initializeQueueTracker() {
  if (!Navigation.requireAuth('student')) return;

  isQueuePageActive = true;

  socket.off('queue:created', handleQueueCreated);
  socket.off('queue:updated', handleQueueUpdated);

  socket.on('queue:created', handleQueueCreated);
  socket.on('queue:updated', handleQueueUpdated);

  refreshButton = document.getElementById('btn-refresh-queue');

  refreshButton?.addEventListener('click', handleRefreshQueue);

  await loadQueueTracker();
}

export function destroyQueueTracker() {
  isQueuePageActive = false;
  queueLoadVersion++;

  socket.off('queue:created', handleQueueCreated);
  socket.off('queue:updated', handleQueueUpdated);

  refreshButton?.removeEventListener('click', handleRefreshQueue);
  refreshButton = null;
}

function handleRefreshQueue() {
  if (!isQueuePageActive) return;

  Toast.info('Refreshing live queue position...');
  loadQueueTracker();
}

function handleQueueCreated(data) {
    if (!isQueuePageActive) return;

    const queue = data?.queue;

    if (!queue) return;

    const queueNumber = queue.queueNumber
        ? `Q-${String(queue.queueNumber).padStart(3, '0')}`
        : null;

    Toast.success(
        queueNumber
            ? `Your queue ticket ${queueNumber} has been created. Please wait for your turn.`
            : 'Your queue ticket has been created. Please wait for your turn.'
    );

    loadQueueTracker();
}

function handleQueueUpdated(data) {
    if (!isQueuePageActive) return;

    const queue = data?.queue;

    if (!queue) return;

    const container = document.getElementById('queue-display-container');
    if (!container) return;

    // only process updates for the ticket currently displayed
    const currentTicketId = container.dataset.queueTicketId;

    if (queue.publicId !== currentTicketId) return;

    const status = String(queue.status || '')
        .toLowerCase()
        .trim()
        .replace(/[\s-]+/g, '_');

    // refresh position and estimated time without showing a status toast
    if (status === 'waiting' && container.dataset.queueStatus === 'waiting') {
        loadQueueTracker();
        return;
    }

    switch (status) {
        case 'waiting':
            Toast.info('Your queue status is now Waiting.');
            break;

        case 'called':
            Toast.info('Your number has been called! Please proceed to your consulting room.');
            break;

        case 'in_progress':
            Toast.info('Your consultation has started.');
            break;

        case 'completed':
            Toast.success('Your consultation has been completed. Thank you for visiting the Health Centre!');
            break;

        case 'no_show':
            Toast.warning('Your ticket has been marked as No Show. Please speak with reception for assistance.');
            break;

        case 'cancelled':
            Toast.info('Your queue ticket has been cancelled.');
            break;

        default:
            return;
    }

    loadQueueTracker();
}

function formatEstimatedWait(minutes, status) {
    // No remaining wait once the student is called or beyond.
    if (['called', 'in_progress', 'completed'].includes(status)) {
        return '0 mins';
    }

    if (status === 'no_show' || status === 'cancelled') {
        return '0 mins';
    }

    if (minutes == null) return '0 mins';

    const totalMinutes = Math.max(0, Number(minutes));

    if (!Number.isFinite(totalMinutes) || totalMinutes === 0) {
        return '0 mins';
    }

    if (totalMinutes < 60) return `${totalMinutes} mins`;

    const hours = Math.floor(totalMinutes / 60);
    const remainingMinutes = totalMinutes % 60;

    return `${hours} hr${hours > 1 ? 's' : ''}${
        remainingMinutes ? ` ${remainingMinutes} mins` : ''
    }`;
}

async function loadQueueTracker() {
  if (!isQueuePageActive) return;

  const currentLoad = ++queueLoadVersion;

  const isCurrentLoad = () =>
    isQueuePageActive && currentLoad === queueLoadVersion;

  const container = document.getElementById('queue-display-container');
  if (!container) return;

  try {
    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);

    if (!user?.id) {
      if (!isCurrentLoad()) return;

      container.innerHTML = `
        <section class="queue-empty-state">
          <h3>Unable to load your queue</h3>
          <p>Please sign in again to view your queue status.</p>
        </section>
      `;
      return;
    }

    const activeTicket = await QueueService.getStudentActiveTicket();

    if (!isCurrentLoad()) return;

    if (!activeTicket) {
      container.dataset.queueTicketId = '';
      container.dataset.queueStatus = '';
      container.dataset.queueCurrentStep = '';

      const appointments = await AppointmentService.getStudentAppointments(user.id);

      if (!isCurrentLoad()) return;

      const approvedApt = appointments.find(a => a.status === APP_CONFIG.APPOINTMENT_STATUS.APPROVED);

      container.innerHTML = `
        <section class="queue-empty-state">
          <div class="queue-empty-icon">
            <svg
              width="40"
              height="40"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2z"
                stroke-dasharray="3 2.4"
              />
              <path d="M9 12h6" />
            </svg>
          </div>

          <h3>No Active Queue Ticket</h3>

          <p>
            You do not currently have an active queue ticket. Queue tickets are issued by Health Centre reception after staff check you in.
          </p>

          <div class="queue-checkin-notice">
            <strong>Check-in Requirement</strong>
            <p>
              ${approvedApt
                ? `Your appointment for <strong>${approvedApt.serviceName}</strong> has been approved. Please present your matric card at reception for check-in.`
                : 'Book an appointment and await clinical approval. Once approved, present your matric card at reception for check-in.'}
            </p>
          </div>

          <div class="queue-empty-actions">
            ${!approvedApt ? `
              <a href="book-appointment.html" class="btn btn-teal">Book New Appointment</a>
            ` : ''}
            <a href="my-appointments.html" class="btn btn-outline-navy">View Appointments</a>
          </div>
        </section>
      `;
      return;
    }

    const rawStatus = String(activeTicket.status || '').toLowerCase().trim();
    const status = rawStatus.replace(/[\s-]+/g, '_');

    const statusConfig = {
      waiting: {
        label: 'Waiting',
        currentStep: 2,
        description: 'Please remain in the reception area until your number is called.'
      },
      called: {
        label: 'Called',
        currentStep: 3,
        description: 'Your number has been called. Please proceed to the assigned consulting room.'
      },
      in_progress: {
        label: 'In Progress',
        currentStep: 4,
        description: 'Your consultation is currently in progress.'
      },
      completed: {
        label: 'Completed',
        currentStep: 5,
        description: 'Your visit is complete. Thank you for visiting the Health Centre.'
      },
      no_show: {
        label: 'No Show',
        currentStep: 4,
        description: 'Your ticket was marked as No Show. Please speak with reception for assistance.'
      },
      cancelled: {
          label: 'Cancelled',
          currentStep: 3,
          description: 'Your queue ticket has been cancelled. Please contact reception if you need assistance.'
      }
    };

    const currentStatus = statusConfig[status] || {
      label: activeTicket.status,
      currentStep: 2,
      description: 'Your queue status is being updated.'
    };

    // Track the previous ticket and status for animations.
    const ticketId = String(activeTicket.publicId || activeTicket.queueNumber);

    const previousTicketId = container.dataset.queueTicketId;
    const previousStatus = container.dataset.queueStatus;
    const previousCurrentStep = Number(container.dataset.queueCurrentStep);

    const isFirstRender = !previousTicketId || previousTicketId !== ticketId;

    const isStatusChanged = !isFirstRender && previousStatus !== status;

    // Only the previously active step should receive a new checkmark.
    const newlyCompletedStep = isStatusChanged &&
      previousCurrentStep < currentStatus.currentStep
        ? previousCurrentStep
        : null;

    const patientsAhead = activeTicket.patientsAhead;
    const estimatedWaitMinutes = activeTicket.estimatedWaitMinutes;

    const queueNumber = activeTicket.queueNumber
      ? `Q-${String(activeTicket.queueNumber).padStart(3, '0')}`
      : '—';

    const steps = status === 'cancelled'
    ? [
        'Checked in',
        'Waiting',
        'Cancelled'
      ]
    : status === 'no_show'
      ? [
          'Checked in',
          'Waiting',
          'Called',
          'No Show'
        ]
      : [
          'Checked in',
          'Waiting',
          'Called',
          'In Progress',
          'Completed'
        ];

    const progressHTML = steps.map((step, index) => {
      const stepNumber = index + 1;
      const isCompleted = stepNumber < currentStatus.currentStep;
      const isCurrent = stepNumber === currentStatus.currentStep;

      const isNew = isCompleted && stepNumber === newlyCompletedStep;
      const isNewCurrent = isCurrent && isStatusChanged;

      return `
        <div class="queue-progress-step ${isCompleted ? 'is-completed' : ''} ${isCurrent ? 'is-current' : ''} ${isNewCurrent ? 'is-new-current' : ''} ${isCurrent && status === 'no_show' ? 'is-no-show' : ''} ${isCurrent && status === 'cancelled' ? 'is-cancelled' : ''}">
          <span class="queue-step-number">${stepNumber}</span>
          <span class="queue-step-label">${step}</span>
            ${isCompleted
              ? `<span class="queue-step-done ${isNew ? 'is-new' : ''}" aria-label="Done">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m5 12 4 4L19 6"/>
                  </svg>
                </span>`
            : isCurrent
              ? `<span class="queue-current-pill ${status === 'no_show' ? 'queue-current-pill-no-show' : ''} ${status === 'cancelled' ? 'queue-current-pill-cancelled' : ''} ${isStatusChanged ? 'is-status-changed' : ''}">${status === 'no_show' ? 'No Show' : status === 'cancelled' ? 'Cancelled' : 'Current'}</span>`
              : ''}
        </div>
      `;
    }).join('');

    const isQueueEnded = ["completed", "cancelled", "no_show"].includes(status);

    const endedClass = isQueueEnded ? "queue-live-pill-cancelled" : "";

    container.innerHTML = `
      <section class="queue-status-card ${isFirstRender ? 'is-first-render' : ''}" aria-live="polite">

        <div class="queue-card-header">
          <h3>Your queue status</h3>
          <span class="queue-live-pill ${endedClass}">
            <span class="queue-live-dot"></span>
              ${isQueueEnded ? 'Ended' : 'Live'}
          </span>
        </div>

        <div class="queue-number-block">
          <span class="queue-number-label">YOUR QUEUE TICKET</span>
          <strong class="queue-number">${queueNumber}</strong>
          <span class="queue-status-pill queue-status-${status} ${isStatusChanged ? 'is-status-changed' : ''}">${currentStatus.label}</span>
        </div>

        <div class="queue-info-grid">

          <div class="queue-info-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/>
              <circle cx="9" cy="7" r="4"/>
              <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>
            </svg>
            <div>
              <strong>${patientsAhead ?? '—'}</strong>
              <span class="queue-info-label">People ahead</span>
            </div>
          </div>

          <div class="queue-info-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="12" r="10"/>
              <polyline points="12 6 12 12 16 14"/>
            </svg>
            <div>
              <strong>${formatEstimatedWait(estimatedWaitMinutes, status)}</strong>
              <span class="queue-info-label">Estimated wait</span>
            </div>
          </div>

          <div class="queue-info-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/>
              <circle cx="12" cy="10" r="2.5"/>
            </svg>
            <div>
              <strong>${activeTicket.assignedClinic?.consultingRoom || 'Not assigned'}</strong>
              <span class="queue-info-label">Consulting Room</span>
            </div>
          </div>

          <div class="queue-info-item">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <circle cx="12" cy="8" r="4"/>
              <path d="M5 21v-2a7 7 0 0 1 14 0v2"/>
            </svg>
            <div>
              <strong>${activeTicket.doctor?.name || 'Not assigned'}</strong>
              <span class="queue-info-label">Doctor</span>
            </div>
          </div>
        </div>

        <div class="queue-progress">
          <h3>Your queue progress</h3>
          <div class="queue-progress-list">
            ${progressHTML}
          </div>
        </div>

        <p class="queue-footnote">
          ${currentStatus.description}
          Wait times are estimates. Emergency cases may be prioritised by clinical staff.
        </p>

      </section>
    `;

    // Save the current state for the next refresh or socket update.
    container.dataset.queueTicketId = ticketId;
    container.dataset.queueStatus = status;
    container.dataset.queueCurrentStep = currentStatus.currentStep;

  } catch (err) {
    if (!isCurrentLoad()) return;

    console.error('[QueueTracker] Failed to load queue:', err);

    container.innerHTML = `
      <section class="queue-empty-state">
        <h3>Unable to load queue status</h3>
        <p>We couldn't retrieve your latest queue information. Please try refreshing.</p>
      </section>
    `;
  }
}
