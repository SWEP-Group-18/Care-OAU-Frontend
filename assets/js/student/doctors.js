
import { attendanceStatus, attendanceAllowsDate } from '../services/doctor-status.js';
import { Utils } from '../core/utils.js';
import { availableSlots, localDate } from '../services/availability.js';
import { Navigation } from '../core/navigation.js';
import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { StudentSidebar } from '../components/student-sidebar.js';
import { Header } from '../components/header.js';
import { DoctorService } from '../services/doctor-service.js';
import { INITIAL_SERVICES, INITIAL_APPOINTMENTS } from '../data/mock-data.js';
import { socket } from '../core/socket.js';

const keys = APP_CONFIG.STORAGE_KEYS;
const seededAppointmentIds = new Set(INITIAL_APPOINTMENTS.map(appointment => appointment.id));

let isDoctorsPageActive = false;
let availabilityRequestId = 0;

let selectedDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Lagos'
}).format(new Date());

let specialty = 'All';

const escape = value => Utils.escapeHtml(String(value ?? ''));
const specialtyOf = doctor => doctor.specialization || doctor.specialty || 'General Medicine';

const formatDate = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-GB', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric'
});

const formatTime = (time) => {
  if (!time) return '';

  const [hours, minutes] = time.split(':');
  const hour = Number(hours);
  const period = hour >= 12 ? 'PM' : 'AM';
  const hour12 = hour % 12 || 12;

  return `${String(hour12).padStart(2, '0')}:${minutes} ${period}`;
};

function updateSelectedDateLabel() {
  const label = document.getElementById('selected-date-label');
  if (!label) return;

  const today = getTodayDate();

  const formattedDate = new Date(`${selectedDate}T12:00:00`).toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });

  label.textContent = selectedDate === today
    ? `Today · ${formattedDate}`
    : formattedDate;
}

function doctorState(doctor) {
  const statusMap = {
    available: { label: 'Available', tone: 'available' },
    in_consultation: { label: 'In Consultation', tone: 'consultation' },
    on_break: { label: 'On Break', tone: 'break' },
    arriving_soon: { label: 'Arriving Soon', tone: 'consultation' },
    off_duty: { label: 'Off Duty', tone: 'off-duty' },
    on_leave: { label: 'On Leave', tone: 'off-duty' }
  };

  const doctorStatus = String(doctor.status || '').toLowerCase();

  const status = { ...(statusMap[doctorStatus] || {
    label: doctor.status || 'Unavailable',
    tone: 'off-duty'
  }) };

  const remaining = Number(doctor.bookableSlots?.remaining ?? 0);

  const isAvailable = remaining > 0 &&
    !['off_duty', 'on_leave'].includes(doctorStatus);

  if (!isAvailable && !['off_duty', 'on_leave'].includes(doctorStatus)) {
    status.label = 'Fully Booked';
    status.tone = 'off-duty';
  }

  return {
    ...status,
    remaining,
    next: doctor.nextAvailable || null,
    isAvailable
  };
}

function renderCard(doctor) {
  const state = doctorState(doctor);

  const initials = (doctor.name || 'Doctor')
    .replace(/^Dr\.?\s*(\(Mrs\)\s*)?/i, '')
    .split(/\s+/)
    .filter(Boolean)
    .map(part => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const href = date => {
    const params = new URLSearchParams({
      doctorId: doctor.publicId || doctor.id,
      date
    });

    const serviceId = doctor.serviceId ||
      doctor.service?.publicId ||
      doctor.service?.id;

    if (serviceId) {
      params.set('serviceId', serviceId);
    }

    return `book-appointment.html?${params}`;
  };

  const nextLabel = state.next
    ? `${state.next.date === selectedDate ? '' : formatDate(state.next.date) + ' · '}${formatTime(state.next.time)}`
    : 'No available slots';

  return `<article class="availability-card" data-doctor-id="${escape(doctor.id)}">
    <div class="availability-card-top">
      <span class="availability-avatar" aria-hidden="true">${escape(initials)}</span>
      <span class="availability-badge availability-badge--${state.tone}"><span aria-hidden="true"></span>${escape(state.label)}</span>
    </div>
    <div class="availability-identity">
      <h2>${escape(doctor.name)}</h2>
      <p>${escape(specialtyOf(doctor))}</p>
    </div>
    <dl class="availability-details">
      <div><dt>Working hours</dt><dd>${escape(formatTime(doctor.startTime))} – ${escape(formatTime(doctor.endTime))}</dd></div>
      <div><dt>Appointment slots</dt><dd class="availability-slots ${state.remaining ? '' : 'availability-slots--empty'}">${state.remaining} ${state.remaining === 1 ? 'slot' : 'slots'} left</dd></div>
      <div><dt>Next available</dt><dd>${escape(nextLabel)}</dd></div>
    </dl>
    <div class="availability-actions">
      ${state.isAvailable
        ? `<a class="button button-primary" href="${escape(href(selectedDate))}" aria-label="Book appointment with ${escape(doctor.name)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2"/>
              <path d="M16 2v4M8 2v4M3 10h18"/>
            </svg>
            Book Appointment
          </a>`
        : `<button class="button button-primary" disabled aria-disabled="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="18" rx="2"/>
              <path d="M16 2v4M8 2v4M3 10h18"/>
            </svg>
            Book Appointment
          </button>`}
    </div>
  </article>`;
}

let currentAvailabilityState = {
  status: 'loading',
  doctors: [],
  statusCode: null
};

function refreshSpecialties(doctorsList = []) {
  const select = document.getElementById('filter-specialty');
  if (!select) return;

  const values = [...new Set(doctorsList.map(specialtyOf))].sort();

  if (!values.includes(specialty)) specialty = 'All';

  select.replaceChildren(
    new Option('All Specialties', 'All'),
    ...values.map(value => new Option(value, value))
  );

  select.value = specialty;
}

function renderDoctors() {
  const listEl = document.getElementById('doctor-list');
  const summaryEl = document.getElementById('doctor-results-summary');
  if (!listEl || !summaryEl) return;

  // Loading state
  if (currentAvailabilityState.status === 'loading') {
    summaryEl.textContent = 'Loading doctor records...';
    listEl.innerHTML = `
      <div class="availability-loading" role="status" aria-live="polite">
        <div class="spinner" aria-hidden="true"></div>
        <p>Checking doctor availability...</p>
      </div>`;
    return;
  }

  const allDoctors = currentAvailabilityState.doctors || [];

  // When no doctors exist
  if (currentAvailabilityState.status === 'unavailable') {
      summaryEl.textContent = 'Unable to load doctors';

      listEl.innerHTML = `
        <div class="availability-empty">
          <h2>Unable to load doctor availability</h2>
          <p>${escape(currentAvailabilityState.message || 'Please check your connection and try again.')}</p>
        </div>`;
      return;
  }

  if (currentAvailabilityState.status === 'empty' || allDoctors.length === 0) {
      summaryEl.textContent = '0 doctors available';

      listEl.innerHTML = `
        <div class="availability-empty">
          <h2>No doctors available yet</h2>
          <p>No doctors are scheduled to work on this date. Please check another date.</p>
        </div>`;
      return;
  }

  // Filtered by specialty
  const filtered = allDoctors.filter(doctor => specialty === 'All' || specialtyOf(doctor) === specialty);

  // Filter empty state
  if (filtered.length === 0) {
    summaryEl.textContent = `0 doctors in ${specialty}`;
    listEl.innerHTML = `
      <div class="availability-empty">
        <div class="empty-icon" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="11" cy="11" r="8"></circle>
            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
          </svg>
        </div>
        <h2>No doctors found</h2>
        <p>Try another specialty or check back for updated schedules.</p>
      </div>`;
    return;
  }

  // Normal populated state
  summaryEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'doctor' : 'doctors'}${specialty === 'All' ? ' across all specialties' : ' in ' + specialty}`;
  listEl.innerHTML = filtered.map(renderCard).join('');
}

async function fetchAndDisplayDoctors({ showLoading = true } = {}) {
  const requestId = ++availabilityRequestId;

  if (showLoading) {
    currentAvailabilityState = { status: 'loading', doctors: [] };
    renderDoctors();
  }

  const availability = await DoctorService.getDoctorAvailability(selectedDate);

  // Ignore outdated requests or responses after leaving the page.
  if (!isDoctorsPageActive || requestId !== availabilityRequestId) return;

  currentAvailabilityState = availability;
  refreshSpecialties(availability.doctors || []);
  renderDoctors();
}

function getTodayDate() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos'
  }).format(new Date());
}

function handleDoctorChange() {
  if (!isDoctorsPageActive) return;

  fetchAndDisplayDoctors({ showLoading: false });
}

export function initializeDoctors() {
  if (!Navigation.requireAuth('student')) return;

  const dateInput = document.getElementById('filter-date');
  const specialtyInput = document.getElementById('filter-specialty');

  if (!dateInput || !specialtyInput) return;

  isDoctorsPageActive = true;

  // Listen for doctor availability and capacity changes.
  socket.off('doctor:created', handleDoctorChange);
  socket.off('doctor:updated', handleDoctorChange);
  socket.off('doctor:deleted', handleDoctorChange);

  socket.on('doctor:created', handleDoctorChange);
  socket.on('doctor:updated', handleDoctorChange);
  socket.on('doctor:deleted', handleDoctorChange);

  const today = getTodayDate();

  dateInput.min = today;

  if (selectedDate < today) {
    selectedDate = today;
  }

  dateInput.value = selectedDate;

  updateSelectedDateLabel();

  // Open the native date picker when the field is clicked
  dateInput.addEventListener('click', () => {
    if (typeof dateInput.showPicker === 'function') {
      try {
        dateInput.showPicker();
      } catch (error) {
        // The native input remains clickable as a fallback.
      }
    }
  });

  // Update selected date and reload doctor availability
  dateInput.addEventListener('change', () => {
    if (!dateInput.value || !dateInput.checkValidity()) {
      dateInput.value = selectedDate;
      return;
    }

    selectedDate = dateInput.value;
    updateSelectedDateLabel();
    fetchAndDisplayDoctors();
  });

  specialtyInput.addEventListener('change', event => {
    specialty = event.target.value;
    renderDoctors();
  });

  const gridBtn = document.getElementById('view-grid');
  const listBtn = document.getElementById('view-list');
  const grid = document.getElementById('doctor-list');

  if (gridBtn && listBtn && grid) {
    grid.classList.add('list-view');
    listBtn.setAttribute('aria-pressed', 'true');
    gridBtn.setAttribute('aria-pressed', 'false');
  }

  if (gridBtn && listBtn && grid) {
    gridBtn.addEventListener('click', () => {
      grid.classList.remove('list-view');
      gridBtn.setAttribute('aria-pressed', 'true');
      listBtn.setAttribute('aria-pressed', 'false');
    });

    listBtn.addEventListener('click', () => {
      grid.classList.add('list-view');
      listBtn.setAttribute('aria-pressed', 'true');
      gridBtn.setAttribute('aria-pressed', 'false');
    });
  }

  fetchAndDisplayDoctors();
}

export function destroyDoctors() {
  isDoctorsPageActive = false;
  availabilityRequestId++;

  socket.off('doctor:created', handleDoctorChange);
  socket.off('doctor:updated', handleDoctorChange);
  socket.off('doctor:deleted', handleDoctorChange);
}
