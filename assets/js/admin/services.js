import { Utils } from '../core/utils.js';
import { Navigation } from '../core/navigation.js';
/**
 * Care-OAU - Admin Service Management Logic
 * Handles medical services configuration, Monday-Sunday multi-select days,
 * referral requirements, and capacity controls.
 */

import { MedicalService } from '../services/medical-service.js';
import { AdminSidebar } from '../components/admin-sidebar.js';
import { Header } from '../components/header.js';
import { Modal } from '../components/modal.js';
import { Toast } from '../components/toast.js';
import { Dropdown } from '../components/dropdown.js';
import { FormValidator } from '../components/form-validation.js';

let isServicesPageActive = false;
let servicesPageSession = 0;
let servicesControlsController = null;

export async function initializeServices() {
  if (!Navigation.requireAuth('admin')) return;

  isServicesPageActive = true;
  servicesPageSession++;

  servicesControlsController = new AbortController();

  initControls();
  await loadServicesTable();
}

export function destroyServices() {
  isServicesPageActive = false;
  servicesPageSession++;

  servicesControlsController?.abort();
  servicesControlsController = null;
}

function initControls() {
  const signal = servicesControlsController?.signal;

  const btnAdd = document.getElementById('btn-add-service');
  if (btnAdd) {
    btnAdd.addEventListener('click', () => {
      openServiceModal(null);
    }, { signal });
  }

  const form = document.getElementById('form-service');
  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      const session = servicesPageSession;

      const serviceId = document.getElementById('service-id').value;
      const nameInput = document.getElementById('service-name');
      const descInput = document.getElementById('service-description');
      const startTimeInput = document.getElementById('service-start-time');
      const endTimeInput = document.getElementById('service-end-time');
      const capacityInput = document.getElementById('service-capacity');
      const referralCheck = document.getElementById('service-referral');

      let isValid = true;
      if (!FormValidator.validateRequired(nameInput, 'Service Title')) isValid = false;
      if (!FormValidator.validateRequired(descInput, 'Description')) isValid = false;

      // Monday-Sunday multi-select validation
      const selectedDays = Dropdown.getSelectedDays('service-day-selector-container');
      const daysError = document.getElementById('service-days-error');
      if (selectedDays.length === 0) {
        if (daysError) {
          daysError.textContent = 'Please select at least one active operating day (Monday–Sunday).';
          daysError.style.display = 'block';
        }
        isValid = false;
      } else {
        if (daysError) daysError.style.display = 'none';
      }

      if (!startTimeInput.value || !endTimeInput.value || startTimeInput.value >= endTimeInput.value) { Toast.warning('End time must be after start time.'); isValid = false; }
      if (!Number.isInteger(Number(capacityInput.value)) || Number(capacityInput.value) < 1) { Toast.warning('Enter a positive whole number for daily capacity.'); isValid = false; }
      if (!isValid) return;

      const serviceData = {
        name: nameInput.value.trim(),
        description: descInput.value.trim(),
        operatingDays: selectedDays,
        startTime: startTimeInput.value,
        endTime: endTimeInput.value,
        opensAt: startTimeInput.value,
        closesAt: endTimeInput.value,
        dailyCapacity: parseInt(capacityInput.value, 10) || 50,
        requiresReferral: referralCheck.checked
      };

      if (serviceId) {
        serviceData.publicId = serviceId;
        serviceData.id = serviceId;
      }

      const submitBtn = document.getElementById('btn-save-service');
      const originalBtnText = submitBtn ? submitBtn.textContent : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving Service...';
      }

      try {
        await MedicalService.saveService(serviceData);

        if (!isServicesPageActive || session !== servicesPageSession) return;

        Modal.close('service-form-modal');
        Toast.success(serviceId ? 'Service configuration updated successfully!' : 'New clinical service created successfully!');
        await loadServicesTable();
      } catch (err) {
        if (!isServicesPageActive || session !== servicesPageSession) return;

        console.error('[AdminServices] Save failed:', err);
        Toast.error(err.message || 'Failed to save medical service.');
      } finally {
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalBtnText;
        }
      }
    }, { signal });
  }
}

async function loadServicesTable() {
  if (!isServicesPageActive) return;

  const session = servicesPageSession;
  const tbody = document.getElementById('services-tbody');
  if (!tbody) return;

  try {
    const services = await MedicalService.getAllServices();

    if (!isServicesPageActive || session !== servicesPageSession) return;

    if (!Array.isArray(services) || services.length === 0) {
      tbody.innerHTML = `
        <div style="grid-column: 1 / -1; text-align: center; padding: var(--space-8); background: var(--color-surface); border: 1px dashed var(--color-border); border-radius: var(--radius-lg);">
          <p class="text-secondary" style="margin-bottom: var(--space-3);">No clinical services have been configured yet.</p>
          <p class="text-sm text-secondary">Click <strong>Add New Clinical Service</strong> above to register a healthcare unit.</p>
        </div>
      `;
      return;
    }

    tbody.innerHTML = services.map(srv => {
      const pid = srv.publicId || srv.id;
      const isOpen = srv.status === 'open' || srv.isActive === true;

      return `<article class="service-card">
        <div class="service-card-head">
          <span class="service-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M11 2v2M5 2v2M5 3H4a2 2 0 0 0-2 2v4a6 6 0 0 0 12 0V5a2 2 0 0 0-2-2h-1M8 15a6 6 0 0 0 12 0v-3"/>
              <circle cx="20" cy="10" r="2"/>
            </svg>
          </span>
  
          <div class="service-card-header-actions">
            <span class="service-status-badge ${isOpen ? 'is-open' : 'is-closed'}">
              ${isOpen ? 'Open' : 'Closed'}
            </span>
  
            <button
              type="button"
              class="btn-delete-service"
              title="Delete clinical service"
              aria-label="Delete ${Utils.escapeHtml(srv.name)}"
              onclick="deleteMedicalService('${pid}', '${Utils.escapeHtml(srv.name)}')"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5"/>
              </svg>
            </button>
          </div>
        </div>
  
        <h2>${Utils.escapeHtml(srv.name)}</h2>
        <p class="service-card-description">${Utils.escapeHtml(srv.description)}</p>  
        <dl class="service-card-details">
          <div>
            <dt>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="3" y="4" width="18" height="17" rx="2"></rect>
                <path d="M16 2v4M8 2v4M3 10h18"></path>
              </svg>
              Operating days
            </dt>
            <dd>${(srv.operatingDays || []).map(d => d.slice(0, 3)).join(', ')}</dd>
          </div>
  
          <div>
            <dt>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9"></circle>
                <path d="M12 7v5l3 2"></path>
              </svg>
              Service hours
            </dt>
            <dd>${srv.startTime || '08:00'} - ${srv.endTime || '18:00'}</dd>
          </div>
  
          <div>
            <dt>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"></path>
                <circle cx="10" cy="7" r="4"></circle>
                <path d="M20 8v6M23 11h-6"></path>
              </svg>
              Daily capacity
            </dt>
            <dd>${srv.dailyCapacity} patients</dd>
          </div>
  
          <div>
            <dt>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"></path>
                <path d="m9 12 2 2 4-4"></path>
              </svg>
              Referral
            </dt>
            <dd>${srv.requiresReferral ? 'Required' : 'Not required'}</dd>
          </div>
        </dl>
  
        <div class="service-card-actions">
          <button
            type="button"
            class="service-icon-button"
            title="Edit service"
            aria-label="Edit ${Utils.escapeHtml(srv.name)}"
            onclick="editMedicalService('${pid}')"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M12 20h9"></path>
              <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"></path>
            </svg>
          </button>
  
          <button
            type="button"
            class="service-icon-button"
            title="${isOpen ? 'Close bookings' : 'Open bookings'}"
            aria-label="${isOpen ? 'Close bookings' : 'Open bookings'} for ${Utils.escapeHtml(srv.name)}"
            onclick="toggleServiceActiveStatus('${pid}')"
          >
            ${isOpen
              ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2"></rect>
                  <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
                </svg>`
              : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <rect x="3" y="11" width="18" height="11" rx="2"></rect>
                  <path d="M7 11V7a5 5 0 0 1 9.5-2"></path>
                </svg>`
            }
          </button>
        </div>
      </article>`;
    }).join('');
  } catch (err) {
    if (!isServicesPageActive || session !== servicesPageSession) return;

    console.error('[AdminServices] Failed to load services:', err);
    tbody.innerHTML = `
      <div style="grid-column: 1 / -1; text-align: center; padding: var(--space-8); background: var(--color-surface); border: 1px solid var(--color-danger); border-radius: var(--radius-lg);">
        <p style="color: var(--color-danger); margin-bottom: var(--space-2);">Failed to load clinical services from backend.</p>
        <p class="text-sm text-secondary">${Utils.escapeHtml(err.message || 'Please check your connection and try again.')}</p>
      </div>
    `;
  }
}

function openServiceModal(srv = null) {
  if (!isServicesPageActive) return;

  const modalTitle = document.getElementById('service-modal-title');
  const idInput = document.getElementById('service-id');
  const nameInput = document.getElementById('service-name');
  const descInput = document.getElementById('service-description');
  const startTimeInput = document.getElementById('service-start-time');
  const endTimeInput = document.getElementById('service-end-time');
  const capacityInput = document.getElementById('service-capacity');
  const referralCheck = document.getElementById('service-referral');

  if (srv) {
    modalTitle.textContent = `Edit Service — ${srv.name}`;
    idInput.value = srv.publicId || srv.id || '';
    nameInput.value = srv.name || '';
    descInput.value = srv.description || '';
    startTimeInput.value = srv.startTime || '08:00';
    endTimeInput.value = srv.endTime || '18:00';
    capacityInput.value = srv.dailyCapacity || 50;
    referralCheck.checked = !!srv.requiresReferral;
    Dropdown.setupDaySelector('service-day-selector-container', srv.operatingDays || []);
  } else {
    modalTitle.textContent = 'Add New Clinical Service';
    idInput.value = '';
    nameInput.value = '';
    descInput.value = '';
    startTimeInput.value = '08:00';
    endTimeInput.value = '18:00';
    capacityInput.value = '50';
    referralCheck.checked = false;
    Dropdown.setupDaySelector('service-day-selector-container', ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
  }

  Modal.open('service-form-modal');
}

// Global actions
window.editMedicalService = async (publicId) => {
  if (!isServicesPageActive) return;

  const session = servicesPageSession;

  try {
    const srv = await MedicalService.getServiceByPublicId(publicId);

    if (!isServicesPageActive || session !== servicesPageSession) return;

    if (srv) {
      openServiceModal(srv);
    } else {
      Toast.error('Service details could not be found.');
    }
  } catch (err) {
    if (!isServicesPageActive || session !== servicesPageSession) return;

    Toast.error(err.message || 'Failed to load service details.');
  }
};

window.toggleServiceActiveStatus = async (publicId) => {
  if (!isServicesPageActive) return;

  const session = servicesPageSession;

  try {
    await MedicalService.toggleStatus(publicId);

    if (!isServicesPageActive || session !== servicesPageSession) return;

    Toast.info('Service status updated successfully.');
    await loadServicesTable();
  } catch (err) {
    if (!isServicesPageActive || session !== servicesPageSession) return;

    Toast.error(err.message || 'Failed to update service status.');
  }
};

window.deleteMedicalService = (publicId, serviceName) => {
  if (!isServicesPageActive) return;

  const title = serviceName || 'this clinical service';

  Modal.confirm({
    title: 'Delete Clinical Service',
    message: `
      <div style="text-align: left;">
        <p style="margin-bottom: var(--space-2); color: var(--color-text);">Are you sure you want to delete <strong>${Utils.escapeHtml(title)}</strong>?</p>
        <p class="text-xs text-secondary">This service will be removed from hospital clinic operations and student appointment booking.</p>
      </div>
    `,
    confirmText: 'Delete Service',
    cancelText: 'Cancel',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      if (!isServicesPageActive) return;

      const session = servicesPageSession;

      try {
        await MedicalService.deleteService(publicId);

        if (!isServicesPageActive || session !== servicesPageSession) return;

        Toast.info(`Service "${title}" removed successfully.`);
        await loadServicesTable();
      } catch (err) {
        if (!isServicesPageActive || session !== servicesPageSession) return;

        console.error('[AdminServices] Delete failed:', err);
        Toast.error(err.message || 'Failed to remove service.');
      }
    }
  });
};
