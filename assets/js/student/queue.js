import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Student Queue Tracking Logic
 * Renders real-time queue ticket monitor, position ahead, currently serving,
 * and hospital check-in demo triggers.
 */

import { QueueService } from '../services/queue-service.js';
import { AppointmentService } from '../services/appointment-service.js';
import { StudentSidebar } from '../components/student-sidebar.js';
import { Header } from '../components/header.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { Toast } from '../components/toast.js';
import { SyncManager } from '../core/sync-manager.js';
import { socket } from '../core/socket.js';

document.addEventListener('DOMContentLoaded', () => {
  if (!Navigation.requireAuth('student')) return;
  Header.render('Real-time Queue Tracking');
  StudentSidebar.render();

  loadQueueTracker();

  socket.on('queue:created', handleQueueCreated);

  const refreshBtn = document.getElementById('btn-refresh-queue');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      Toast.info('Refreshing live queue position...');
      loadQueueTracker();
    });
  }
});

function handleQueueCreated() {
  loadQueueTracker();
}

async function loadQueueTracker() {
  const container = document.getElementById('queue-display-container');
  if (!container) return;

  try {
    const user = Storage.get(APP_CONFIG.STORAGE_KEYS.AUTH_USER);

    if (!user?.id) {
      container.innerHTML = `
        <section class="queue-empty-state">
          <h3>Unable to load your queue</h3>
          <p>Please sign in again to view your queue status.</p>
        </section>
      `;
      return;
    }

    const activeTicket = await QueueService.getStudentActiveTicket();

    if (!activeTicket) {
      const appointments = await AppointmentService.getStudentAppointments(user.id);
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

    if (['completed', 'no_show', 'cancelled'].includes(status)) {
      const isCompleted = status === 'completed';
      const isNoShow = status === 'no_show';

      container.innerHTML = `
        <section class="queue-empty-state">
          <span class="queue-terminal-status">${isCompleted ? 'Completed' : isNoShow ? 'No Show' : 'Cancelled'}</span>
          <h3>${isCompleted ? 'Your visit is complete' : isNoShow ? 'You missed your call' : 'Your queue ticket was cancelled'}</h3>
          <p>
            ${isCompleted
              ? 'Thank you for visiting the Health Centre. Your appointment history has been updated.'
              : isNoShow
                ? 'Your ticket was marked as a no show. Please speak with reception for assistance.'
                : 'Your queue ticket was cancelled. Please contact reception if you need assistance.'}
          </p>
          <a href="my-appointments.html" class="btn btn-outline-navy">View Appointments</a>
        </section>
      `;
      return;
    }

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
      }
    };

    const currentStatus = statusConfig[status] || {
      label: activeTicket.status,
      currentStep: 2,
      description: 'Your queue status is being updated.'
    };

    const patientsAhead = activeTicket.patientsAhead;
    const estimatedWaitMinutes = activeTicket.estimatedWaitMinutes;

    const queueNumber = activeTicket.queueNumber ? `Q-${String(activeTicket.queueNumber).padStart(3, '0')}` : '—';
    const steps = [
      'Checked in',
      'Waiting',
      'Called',
      'In progress',
      'Completed'
    ];

    const progressHTML = steps.map((step, index) => {
      const stepNumber = index + 1;
      const isCompleted = status === 'completed' || stepNumber < currentStatus.currentStep;
      const isCurrent = status !== 'completed' && stepNumber === currentStatus.currentStep;

      return `
        <div class="queue-progress-step ${isCompleted ? 'is-completed' : ''} ${isCurrent ? 'is-current' : ''}">
          <span class="queue-step-number">${stepNumber}</span>
          <span class="queue-step-label">${step}</span>
            ${isCompleted
              ? `<span class="queue-step-done" aria-label="Done">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
                    <path d="m5 12 4 4L19 6"/>
                  </svg>
                </span>`
            : isCurrent
              ? `<span class="queue-current-pill">Current</span>`
              : ''}
        </div>
      `;
    }).join('');

    container.innerHTML = `
      <section class="queue-status-card" aria-live="polite">

        <div class="queue-card-header">
          <h3>Your queue status</h3>
          <span class="queue-live-pill">
            <span class="queue-live-dot"></span>
            Live
          </span>
        </div>

        <div class="queue-number-block">
          <span class="queue-number-label">YOUR QUEUE TICKET</span>
          <strong class="queue-number">${queueNumber}</strong>
          <span class="queue-status-pill">${currentStatus.label}</span>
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
              <strong>${estimatedWaitMinutes != null
                ? `${estimatedWaitMinutes} mins`
                : '—'}</strong>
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

  } catch (err) {
    console.error('[QueueTracker] Failed to load queue:', err);

    container.innerHTML = `
      <section class="queue-empty-state">
        <h3>Unable to load queue status</h3>
        <p>We couldn't retrieve your latest queue information. Please try refreshing.</p>
      </section>
    `;
  }
}

window.addEventListener('storage', event => { if (event.key?.startsWith('care_oau_')) loadQueueTracker(); });
