
import { DOCTOR_STATUSES, attendanceStatus, statusTone, doctorLoad, saveDoctorStatus } from '../services/doctor-status.js';
import { Utils } from '../core/utils.js';
import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Admin Doctor Management Logic
 * Configures doctor schedules, working days, daily capacity limits, and on-leave toggles.
 */

import { DoctorService } from '../services/doctor-service.js';
import { MedicalService } from '../services/medical-service.js';
import { INITIAL_SERVICES } from '../data/mock-data.js';
import { AdminSidebar } from '../components/admin-sidebar.js';
import { Header } from '../components/header.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { Dropdown } from '../components/dropdown.js';
import { FormValidator } from '../components/form-validation.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { socket } from '../core/socket.js';

let activeDayFilter = 'All';
let searchQuery = '';
let isDoctorsPageActive = false;
let doctorsPageSession = 0;
let doctorsControlsController = null;

function handleDoctorChange(data) {
  if (!isDoctorsPageActive) return;
  if (!data?.doctor?.publicId) return;

  loadDoctorsTable();
}

export async function initializeDoctors() {
  if (isDoctorsPageActive) return;
  if (!Navigation.requireAuth('admin')) return;

  isDoctorsPageActive = true;
  doctorsPageSession++;

  doctorsControlsController = new AbortController();

  initControls();

  updateActiveDayFilterTab();

  // Listen for real-time doctor changes.
  socket.off('doctor:created', handleDoctorChange);
  socket.off('doctor:updated', handleDoctorChange);
  socket.off('doctor:deleted', handleDoctorChange);

  socket.on('doctor:created', handleDoctorChange);
  socket.on('doctor:updated', handleDoctorChange);
  socket.on('doctor:deleted', handleDoctorChange);

  loadDoctorsTable();
}

export function destroyDoctors() {
  isDoctorsPageActive = false;
  doctorsPageSession++;

  // Remove doctor socket listeners when leaving the page.
  socket.off('doctor:created', handleDoctorChange);
  socket.off('doctor:updated', handleDoctorChange);
  socket.off('doctor:deleted', handleDoctorChange);

  doctorsControlsController?.abort();
  doctorsControlsController = null;
}


function updateActiveDayFilterTab() {
  const dayTabs = document.getElementById('admin-day-tabs');
  if (!dayTabs) return;

  dayTabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
    btn.style.transition = 'none';
    btn.classList.toggle('active', btn.dataset.day === activeDayFilter);
  });

  requestAnimationFrame(() => {
    dayTabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
      btn.style.removeProperty('transition');
    });
  });
}


function initControls() {
  const signal = doctorsControlsController.signal;

  const searchInput = document.getElementById('admin-doc-search');
  if (searchInput) {
    searchInput.value = searchQuery;

    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value.toLowerCase().trim();
      loadDoctorsTable();
    }, { signal });
  }

  const dayTabs = document.getElementById('admin-day-tabs');
  if (dayTabs) {
    dayTabs.querySelectorAll('.tab-filter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        if (activeDayFilter === btn.dataset.day) return;

        dayTabs.querySelectorAll('.tab-filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        activeDayFilter = btn.dataset.day;
        loadDoctorsTable();
      }, { signal });
    });
  }

  const btnAdd = document.getElementById('btn-add-doctor');
  if (btnAdd) {
    btnAdd.addEventListener('click', async () => {
      await openDoctorModal(null);
    }, { signal });
  }

  const form = document.getElementById('form-doctor');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      const docId = document.getElementById('doc-id').value;
      const nameInput = document.getElementById('doc-name');
      const titleInput = document.getElementById('doc-title');
      const serviceSelect = document.getElementById('doc-service');
      const startTimeInput = document.getElementById('doc-start-time');
      const endTimeInput = document.getElementById('doc-end-time');
      const roomInput = document.getElementById('doc-room');

      let isValid = true;

      if (!FormValidator.validateRequired(nameInput, 'Doctor Name')) isValid = false;
      if (!FormValidator.validateRequired(titleInput, 'Professional Title')) isValid = false;

      const selectedDays = Dropdown.getSelectedDays('doctor-day-selector-container');
      const daysError = document.getElementById('doc-days-error');

      if (selectedDays.length === 0) {
        if (daysError) {
          daysError.textContent = 'Select at least one duty working day.';
          daysError.style.display = 'block';
        }
        isValid = false;
      } else {
        if (daysError) daysError.style.display = 'none';
      }

      if (!startTimeInput.value || !endTimeInput.value || startTimeInput.value >= endTimeInput.value) {
        Toast.warning('End time must be after start time.');
        isValid = false;
      }

      if (!isValid) return;

      const serviceOption = serviceSelect.options[serviceSelect.selectedIndex];

      const doctorData = {
        name: nameInput.value.trim(),
        title: titleInput.value.trim(),
        serviceId: serviceSelect.value,
        specialization: serviceOption ? serviceOption.text : 'General Medical Consultation',
        workingDays: selectedDays,
        startTime: startTimeInput.value,
        endTime: endTimeInput.value,
        room: roomInput.value.trim() || 'General Clinic',
        isAdminCreated: true
      };

      if (docId) {
        doctorData.id = docId;
        doctorData.publicId = docId;
      }

      const saveBtn = document.getElementById('btn-save-doctor');

      if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving physician...';
      }

      try {
        const res = await DoctorService.saveDoctor(doctorData);

        if (res && res.success === false) {
          Toast.error(res.message || 'Unable to save doctor profile.');
          return;
        }

        Modal.close('doctor-form-modal');

        if (res?.createdOnBackend || res?.updatedOnBackend) {
          Toast.success(docId
            ? 'Doctor schedule updated successfully.'
            : 'New physician added successfully.'
          );
        }

        await loadDoctorsTable();

      } catch (err) {
        console.error('[AdminDoctors] Save error:', err);
        Toast.error(err.message || 'Failed to save doctor.');

      } finally {
        if (saveBtn) {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Doctor Schedule';
        }
      }
    }, { signal });
  }
}

async function loadDoctorsTable() {
  if (!isDoctorsPageActive) return;

  const tbody = document.getElementById('doctors-manage-tbody');
  if (!tbody) return;

  const pageSession = doctorsPageSession;

  try {
    const doctors = await DoctorService.getFilteredDoctors({
      day: activeDayFilter,
      query: searchQuery
    });

    if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

    if (!doctors.length) {
      tbody.innerHTML = searchQuery || activeDayFilter !== 'All'
        ? '<div class="quiet-card"><h3>No matching doctors found</h3><p>Try another name or working day filter.</p></div>'
        : '<div class="quiet-card"><h3>No doctors added yet</h3><p>Click "Add New Physician" to set up clinic duty rosters.</p></div>';
      return;
    }

    tbody.innerHTML = doctors.map(doc => {
      const docName = String(doc.name || 'Doctor').trim();
      const cleanDocName = docName.replace(/^Dr\.?\s*/i, '');

      const initials = cleanDocName
        .split(/\s+/)
        .filter(Boolean)
        .map(name => name[0])
        .join('')
        .slice(0, 2)
        .toUpperCase() || 'DR';

      const specialization = String(
        doc.specialization || doc.serviceName || doc.title || 'General Medical Consultation'
      ).trim();

      const workingDays = Array.isArray(doc.workingDays)
        ? doc.workingDays
        : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];

      const formatTime = time => {
        const value = String(time || '08:00');
        const match = value.match(/^(\d{1,2}):(\d{2})/);

        if (!match) return value;

        const hours = Number(match[1]);
        const minutes = match[2];
        const period = hours >= 12 ? 'PM' : 'AM';

        return `${String(hours % 12 || 12).padStart(2, '0')}:${minutes} ${period}`;
      };

      const startTime = formatTime(doc.startTime || '08:00');
      const endTime = formatTime(doc.endTime || '16:00');

      const capacity = Math.max(0, Number(doc.dailyCapacity?.total) || 0);
      const load = Math.max(0, Number(doc.dailyCapacity?.booked) || 0);
      const room = String(doc.room || doc.consultingRoom || 'Consulting Room').trim();

      // Attendance status is displayed only.
      const status = attendanceStatus(doc);
      const isOnLeave =
        String(doc.status || '').toLowerCase() === 'on_leave' ||
        String(status).toLowerCase().replace(/\s+/g, '_') === 'on_leave';

      const percentage = capacity > 0
        ? Math.min(100, Math.round((load / capacity) * 100))
        : 0;

      const capacityClass = percentage >= 100
        ? 'is-full'
        : percentage >= 75
          ? 'is-high'
          : '';

      const doctorKey = doc.publicId || doc.id;

      const dayLabels = [
        { label: 'M', day: 'Monday' },
        { label: 'T', day: 'Tuesday' },
        { label: 'W', day: 'Wednesday' },
        { label: 'T', day: 'Thursday' },
        { label: 'F', day: 'Friday' },
        { label: 'S', day: 'Saturday' },
        { label: 'S', day: 'Sunday' }
      ];

      return `
        <article class="management-doctor">

          <!-- DOCTOR IDENTITY -->
          <div class="management-identity">
            <div class="management-avatar">
              ${Utils.escapeHtml(initials)}
            </div>

            <div class="management-name">
              <h3 title="${Utils.escapeHtml(docName)}">
                ${Utils.escapeHtml(docName)}
              </h3>
              <p title="${Utils.escapeHtml(specialization)}">
                ${Utils.escapeHtml(specialization)}
              </p>
            </div>
          </div>

          <!-- DOCTOR STATUS -->
          <div class="management-status">
            <span class="badge badge-${statusTone(status)}">
              ${Utils.escapeHtml(status)}
            </span>

            ${doc.room || doc.consultingRoom
              ? `<small class="management-room" title="${Utils.escapeHtml(room)}">
                  <svg viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" stroke-width="1.8"
                    stroke-linecap="round" stroke-linejoin="round"
                    aria-hidden="true">
                    <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/>
                    <circle cx="12" cy="10" r="2.5"/>
                  </svg>
                  <span>${Utils.escapeHtml(room)}</span>
                </small>`
              : ''
            }
          </div>

          <!-- WORKING DAYS -->
          <div class="management-working-days">
            <div class="working-day-chips">
              ${dayLabels.map(({ label, day }) => `
                <span
                  class="working-day-chip ${workingDays.includes(day) ? 'is-active' : ''}"
                  title="${day}"
                >
                  ${label}
                </span>
              `).join('')}
            </div>

            <small>${startTime} – ${endTime}</small>
          </div>

          <!-- DAILY CAPACITY -->
          <div class="management-capacity">
            <div class="management-capacity-labels">
              <strong>${load} of ${capacity} patients</strong>
              <strong class="dashboard-workload-percentage">${percentage}%</strong>
            </div>

            <div class="dashboard-workload-progress">
              <span
                class="dashboard-workload-progress-fill ${capacityClass}"
                data-width="${percentage}%"
              ></span>
            </div>
          </div>

          <!-- ACTIONS -->
          <div class="management-actions">
            <div class="management-action-buttons">

              <!-- EDIT -->
              <button
                type="button"
                class="management-icon-btn management-edit-btn"
                title="Edit physician"
                aria-label="Edit ${Utils.escapeHtml(docName)}"
                onclick="editDoctorSchedule('${doctorKey}')"
              >
                <svg width="17" height="17" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round">
                  <path d="M12 20h9"/>
                  <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>
                </svg>
              </button>

              <!-- LEAVE / RESUME -->
              <button
                type="button"
                class="management-icon-btn ${isOnLeave ? 'management-resume-btn' : 'management-leave-btn'}"
                data-doctor-id="${Utils.escapeHtml(String(doctorKey))}"
                data-doctor-name="${Utils.escapeHtml(docName)}"
                data-next-status="${isOnLeave ? 'available' : 'on_leave'}"
                title="${isOnLeave ? 'Resume doctor' : 'Put doctor on leave'}"
                aria-label="${isOnLeave ? 'Resume' : 'Leave'} ${Utils.escapeHtml(docName)}"
              >
                ${isOnLeave
                  ? `<svg width="17" height="17" viewBox="0 0 24 24"
                      fill="none" stroke="currentColor" stroke-width="1.8"
                      stroke-linecap="round" stroke-linejoin="round">
                      <path d="M12 8v4l3 2"/>
                      <circle cx="12" cy="12" r="9"/>
                    </svg>`
                  : `<svg width="17" height="17" viewBox="0 0 24 24"
                      fill="none" stroke="currentColor" stroke-width="1.8"
                      stroke-linecap="round" stroke-linejoin="round">
                      <rect x="3" y="4" width="18" height="17" rx="2"/>
                      <path d="M16 2v4M8 2v4M3 10h18"/>
                      <path d="m9 15 2 2 4-4"/>
                    </svg>`
                }
              </button>

              <!-- DELETE -->
              <button
                type="button"
                class="management-icon-btn management-delete-btn"
                title="Delete physician"
                aria-label="Delete ${Utils.escapeHtml(docName)}"
                onclick="deleteDoctorProfile('${doctorKey}', '${Utils.escapeHtml(docName)}')"
              >
                <svg width="17" height="17" viewBox="0 0 24 24"
                  fill="none" stroke="currentColor" stroke-width="1.8"
                  stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 6h18"/>
                  <path d="M8 6V4h8v2"/>
                  <path d="m19 6-1 14H6L5 6"/>
                  <path d="M10 11v5M14 11v5"/>
                </svg>
              </button>

            </div>
          </div>

        </article>
      `;
    }).join('');

    // Animate capacity bars after rendering.
    requestAnimationFrame(() => {
      if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

      tbody.querySelectorAll('.dashboard-workload-progress-fill').forEach(bar => {
        bar.style.width = bar.dataset.width;
      });
    });

    // LEAVE / RESUME ACTION
    tbody.querySelectorAll('[data-next-status]').forEach(button => {
      button.addEventListener('click', () => {
        const id = button.dataset.doctorId;
        const doctorName = button.dataset.doctorName;
        const nextStatus = button.dataset.nextStatus;
        const isResuming = nextStatus === 'available';

        const name = Utils.escapeHtml(doctorName);

        Modal.confirm({
          title: isResuming ? 'Resume Doctor' : 'Put Doctor on Leave',

          message: `
            <div style="text-align: left;">
              <p style="margin-bottom: var(--space-2); color: var(--color-text);">
                ${isResuming
                  ? `Are you sure you want to resume <strong>${name}</strong>?`
                  : `Are you sure you want to put <strong>${name}</strong> on leave?`
                }
              </p>

              <p class="text-xs text-secondary">
                ${isResuming
                  ? 'Their availability will be recalculated using their working days and hours. They may remain off duty if outside their scheduled hours.'
                  : 'The doctor will not receive new appointments until resumed. Existing appointments will not be automatically cancelled or reassigned.'
                }
              </p>
            </div>
          `,

          confirmText: isResuming ? 'Resume Doctor' : 'Confirm Leave',
          cancelText: 'Cancel',

          onConfirm: async () => {
            if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

            button.disabled = true;

            try {
              await DoctorService.updateDoctorStatus(id, nextStatus);

              if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

              Toast.success(
                isResuming
                  ? 'Doctor availability resumed.'
                  : 'Doctor placed on leave.'
              );

              await loadDoctorsTable();

            } catch (error) {
              if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

              Toast.error(error.message || 'Failed to update doctor attendance.');
              await loadDoctorsTable();
            }
          }
        });
      });
    });

  } catch (err) {
    if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

    console.error('[AdminDoctors] Load error:', err);
    Toast.error(err.message || 'Failed to load doctors.');
  }
}

async function openDoctorModal(doc = null) {
  if (!isDoctorsPageActive) return;

  const modalTitle = document.getElementById('doctor-modal-title');
  const docIdInput = document.getElementById('doc-id');
  const nameInput = document.getElementById('doc-name');
  const titleInput = document.getElementById('doc-title');
  const serviceSelect = document.getElementById('doc-service');
  const startTimeInput = document.getElementById('doc-start-time');
  const endTimeInput = document.getElementById('doc-end-time');
  const roomInput = document.getElementById('doc-room');

  // Populate services dropdown
  let services = [];

  try {
    services = await MedicalService.getAllServices();
  } catch (err) {
    console.warn('[DoctorManagement] Failed to fetch services from MedicalService:', err);
  }

  if (!Array.isArray(services) || services.length === 0) {
    try {
      services = await MedicalService.getAvailableServices();
    } catch {}
  }

  if (!isDoctorsPageActive) return;

  if (!Array.isArray(services) || services.length === 0) {
    services = Storage.get(APP_CONFIG.STORAGE_KEYS.SERVICES, INITIAL_SERVICES) || INITIAL_SERVICES || [];
  }

  serviceSelect.innerHTML = services.map(s => {
    const sId = s.publicId || s.id;
    const isSelected = doc && (doc.serviceId === s.id || doc.serviceId === s.publicId);

    return `<option value="${sId}" ${isSelected ? 'selected' : ''}>${Utils.escapeHtml(s.name)}</option>`;
  }).join('');

  if (doc) {
    modalTitle.textContent = `Edit — ${Utils.escapeHtml(doc.name)}`;
    docIdInput.value = doc.id;
    nameInput.value = doc.name;
    titleInput.value = doc.title || '';
    startTimeInput.value = doc.startTime || '08:00';
    endTimeInput.value = doc.endTime || '16:00';
    roomInput.value = doc.room || '';

    Dropdown.setupDaySelector('doctor-day-selector-container', doc.workingDays || []);

  } else {
    modalTitle.textContent = 'Add New Physician to Roster';
    docIdInput.value = '';
    nameInput.value = '';
    titleInput.value = 'Medical Officer';
    startTimeInput.value = '08:00';
    endTimeInput.value = '16:00';
    roomInput.value = 'Consulting Room';

    Dropdown.setupDaySelector('doctor-day-selector-container', [
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday'
    ]);
  }

  Modal.open('doctor-form-modal');
}

// Global actions
window.editDoctorSchedule = async (id) => {
  if (!isDoctorsPageActive) return;

  const pageSession = doctorsPageSession;
  const doctors = await DoctorService.getAllDoctors();

  if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

  const doc = doctors.find(d => d.id === id || d.publicId === id);
  if (doc) await openDoctorModal(doc);
};

window.deleteDoctorProfile = (publicId, doctorName) => {
  if (!isDoctorsPageActive) return;

  const pageSession = doctorsPageSession;
  const name = doctorName || 'this physician';
  Modal.confirm({
    title: 'Delete Physician',
    message: `
      <div style="text-align: left;">
        <p style="margin-bottom: var(--space-2); color: var(--color-text);">Are you sure you want to remove <strong>${Utils.escapeHtml(name)}</strong>?</p>
        <p class="text-xs text-secondary">The doctor will be excluded from new appointment bookings. Historical records will be preserved.</p>
      </div>
    `,
    confirmText: 'Delete Physician',
    cancelText: 'Cancel',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;

      try {
        await DoctorService.deleteDoctor(publicId);
        if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;
        Toast.info(`${name} removed successfully.`);
        await loadDoctorsTable();
      } catch (err) {
        if (!isDoctorsPageActive || pageSession !== doctorsPageSession) return;
        console.error('[AdminDoctors] Delete failed:', err);
        Toast.error(err.message || 'Failed to remove physician.');
      }
    }
  });
};

window.addEventListener('storage', event => {
  if (!isDoctorsPageActive) return;

  if (event.key === APP_CONFIG.STORAGE_KEYS.APPOINTMENTS) {
    loadDoctorsTable();
  }
});

export { openDoctorModal };
