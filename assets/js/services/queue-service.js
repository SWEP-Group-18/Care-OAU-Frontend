/**
 * Care-OAU - Queue Service
 * Manages live patient queue calling, status transitions, position calculations,
 * and hospital reception check-in state.
 */

import { Storage } from '../core/storage.js';
import { APP_CONFIG } from '../core/config.js';
import { INITIAL_QUEUE } from '../data/mock-data.js';
import { Api } from './api-client.js';

export const QueueService = {
  /**
   * Check in a student on arrival (Staff reception action)
   */
  async checkIn(appointmentPublicId) {
    if (!APP_CONFIG.USE_MOCK_DATA) {
      try {
        const res = await Api.post('/queue/check-in', { appointmentPublicId });
        if (res?.data) {
          const ticket = res.data;
          const currentQueue = Storage.get(APP_CONFIG.STORAGE_KEYS.QUEUE, []);
          const updated = [...currentQueue, {
            id: ticket.publicId,
            publicId: ticket.publicId,
            queueNumber: ticket.ticketNumber,
            ticketNumber: ticket.ticketNumber,
            appointmentId: ticket.appointmentPublicId,
            studentName: ticket.studentName,
            matricNo: ticket.matricNo,
            doctorName: ticket.doctorName,
            serviceName: ticket.serviceName,
            status: APP_CONFIG.QUEUE_STATUS.WAITING,
            checkInTime: ticket.checkInTime
          }];
          Storage.set(APP_CONFIG.STORAGE_KEYS.QUEUE, updated);
          return { success: true, ticket };
        }
      } catch (err) {
        if (err.status === 409) {
          return { success: false, message: err.message || 'Student is already checked into live queue.' };
        }
      }
    }
    return { success: true };
  },

  async callPatient(queueId) {
    if (!APP_CONFIG.USE_MOCK_DATA) {
      try {
        await Api.patch('/admin/queue/call-next');
      } catch (err) {
        if (err.code === 'ACTIVE_VISIT_IN_PROGRESS') {
          return { success: false, message: err.message };
        }
      }
    }

    const queue = await this.getQueue();
    const patient = queue.find(q => q.id === queueId || q.publicId === queueId);
    if (!patient || patient.status !== 'Waiting') return { success: false, message: 'This patient is no longer waiting.' };
    if (queue.some(q => ['Called', 'In Progress'].includes(q.status))) return { success: false, message: 'Finish the active visit before calling another patient.' };
    patient.status = APP_CONFIG.QUEUE_STATUS.CALLED;
    patient.calledAt = new Date().toISOString();
    Storage.set(APP_CONFIG.STORAGE_KEYS.QUEUE, queue);
    return { success: true, patient };
  },

  
  async markNoShow(queueId) {
      const cleanId = String(queueId || '').trim();

      if (!cleanId) {
          return {
              success: false,
              message: 'Invalid queue ID.'
          };
      }

      // Mock and emergency queue handling
      if (APP_CONFIG.USE_MOCK_DATA || cleanId.startsWith('emg_')) {
          const queue = await this.getQueue();

          const patient = queue.find(q =>
              String(q.id) === cleanId ||
              String(q.publicId) === cleanId
          );

          if (!patient || !['Waiting', 'Called'].includes(patient.status)) {
              return {
                  success: false,
                  message: 'Only waiting or called patients can be marked absent.'
              };
          }

          patient.status = APP_CONFIG.QUEUE_STATUS.NO_SHOW;
          Storage.set(APP_CONFIG.STORAGE_KEYS.QUEUE, queue);

          const appointments = Storage.get(
              APP_CONFIG.STORAGE_KEYS.APPOINTMENTS,
              []
          );

          Storage.set(
              APP_CONFIG.STORAGE_KEYS.APPOINTMENTS,
              appointments.map(a =>
                  (a.id === patient.appointmentId ||
                  a.publicId === patient.appointmentId)
                      ? { ...a, status: 'No Show' }
                      : a
              )
          );

          return { success: true, patient };
      }

      // Real backend operation
      try {
          await Api.patch(`/admin/queue/${cleanId}/no-show`);

          const queue = await this.getQueue();

          const patient = queue.find(q =>
              String(q.id) === cleanId ||
              String(q.publicId) === cleanId
          );

          return {
              success: true,
              patient: patient || { id: cleanId, publicId: cleanId }
          };

      } catch (err) {
          return {
              success: false,
              message: err.message || 'Unable to mark patient as No Show.'
          };
      }
  },


  /**
   * Admin Action: Cancel Queue Entry
   */
  async cancelQueue(queueId, reason) {
      const cleanId = String(queueId || '').trim();
      const cancellationReason = String(reason || '').trim();

      if (!cleanId) {
          return {
              success: false,
              message: 'Invalid queue ID.'
          };
      }

      if (!cancellationReason) {
          return {
              success: false,
              message: 'Cancellation reason is required.'
          };
      }

      try {
          const res = await Api.patch(
              `/admin/queue/${cleanId}/cancel`,
              { reason: cancellationReason }
          );

          return {
              success: true,
              message: res.message || 'Queue entry cancelled successfully.',
              data: res.data
          };

      } catch (err) {
          return {
              success: false,
              message: err.message || 'Unable to cancel this queue entry.'
          };
      }
  },


  /**
   * Get all active queue items
   */
  async getQueue() {
    if (APP_CONFIG.USE_MOCK_DATA) {
        return INITIAL_QUEUE;
    }

    const res = await Api.get('/admin/queue');
    const raw = res?.data?.queue || res?.data;

    if (!Array.isArray(raw)) {
        throw new Error('Invalid queue response from server.');
    }

    return raw.map(q => {
        const queueNum = q.queueNumber || q.ticketNumber;

        const ticketStr = typeof queueNum === 'number'
            ? `Q-${String(queueNum).padStart(3, '0')}`
            : String(queueNum || '');

        const statusMap = {
            waiting: APP_CONFIG.QUEUE_STATUS.WAITING,
            called: APP_CONFIG.QUEUE_STATUS.CALLED,
            in_progress: APP_CONFIG.QUEUE_STATUS.IN_PROGRESS,
            completed: APP_CONFIG.QUEUE_STATUS.COMPLETED,
            no_show: APP_CONFIG.QUEUE_STATUS.NO_SHOW,
            cancelled: 'Cancelled'
        };

        return {
            id: q.publicId,
            publicId: q.publicId,
            queueNumber: ticketStr,
            ticketNumber: ticketStr,
            appointmentId: q.appointmentPublicId || q.appointment?.publicId,
            studentName: q.student?.name || q.studentName,
            matricNo: q.student?.matricNumber || q.matricNo,
            doctorName: q.doctor?.name || q.doctorName,
            serviceName: q.assignedClinic?.name || q.serviceName,
            room: q.assignedClinic?.consultingRoom || q.room || 'Consulting Room',
            status: statusMap[q.status] || q.status,
            checkInTime: q.checkInTime,
            calledAt: q.calledAt
        };
    });
  },

  
  /**
   * Find student's active queue ticket (if checked in)
   */
  async getStudentActiveTicket() {
    if (APP_CONFIG.USE_MOCK_DATA) return null;

    const res = await Api.get('/queue/me');
    const ticket = res?.data?.queue;

    if (!ticket) return null;

    const statusMap = {
      waiting: APP_CONFIG.QUEUE_STATUS.WAITING,
      called: APP_CONFIG.QUEUE_STATUS.CALLED,
      in_progress: APP_CONFIG.QUEUE_STATUS.IN_PROGRESS,
      completed: APP_CONFIG.QUEUE_STATUS.COMPLETED,
      no_show: APP_CONFIG.QUEUE_STATUS.NO_SHOW,
      cancelled: 'Cancelled'
    };

    const rawStatus = String(ticket.status || '').toLowerCase();

    return {
      id: ticket.publicId,
      publicId: ticket.publicId,
      queueNumber: ticket.queueNumber,
      ticketNumber: ticket.queueNumber,
      status: statusMap[rawStatus] || ticket.status,
      position: ticket.position ?? null,
      patientsAhead: ticket.patientsAhead ?? null,
      doctor: ticket.doctor,
      assignedClinic: ticket.assignedClinic,
      consultingRoom: ticket.assignedClinic?.consultingRoom ?? null,
      estimatedWaitMinutes: ticket.estimatedWaitMinutes ?? null,
    };
  },

  /**
   * Get currently serving patient
   */
  async getCurrentlyServing() {
    const queue = await this.getQueue();
    return queue.find(q => 
      q.status === APP_CONFIG.QUEUE_STATUS.IN_PROGRESS || 
      q.status === APP_CONFIG.QUEUE_STATUS.CALLED
    ) || null;
  },

  /**
   * Calculate how many patients are ahead of a given queue ticket
   */
  async getPatientsAhead(queueNumber) {
    const queue = await this.getQueue();
    const targetIdx = queue.findIndex(q => q.queueNumber === queueNumber);
    if (targetIdx === -1) return 0;

    // Count waiting patients before target
    return queue
      .slice(0, targetIdx)
      .filter(q => q.status === APP_CONFIG.QUEUE_STATUS.WAITING || q.status === APP_CONFIG.QUEUE_STATUS.CALLED)
      .length;
  },

  /**
   * Staff Action: Call next waiting patient
   */
  async callNextPatient() {
      try {
          const res = await Api.patch('/admin/queue/call-next');
          const queue = res?.data?.queue;

          if (!queue) {
              return {
                  success: false,
                  message: 'Unable to retrieve the called patient.'
              };
          }

          const patient = {
              id: queue.publicId,
              publicId: queue.publicId,
              queueNumber: `Q-${String(queue.queueNumber).padStart(3, '0')}`,
              ticketNumber: `Q-${String(queue.queueNumber).padStart(3, '0')}`,
              studentName: queue.student.name,
              matricNo: queue.student.matricNumber,
              doctorName: queue.assignedClinic.name,
              serviceName: queue.assignedClinic.name,
              room: queue.assignedClinic.consultingRoom,
              status: APP_CONFIG.QUEUE_STATUS.CALLED
          };

          return { success: true, patient };

      } catch (err) {
          return {
              success: false,
              message: err.message || 'Unable to call the next patient.'
          };
      }
  },

  /**
   * Staff Action: Start Consultation
   */
  async startConsultation(queueId) {
    const cleanId = String(queueId || '').trim();

    if (!cleanId) {
        return {
            success: false,
            message: 'Invalid queue ID.'
        };
    }

    try {
        const res = await Api.patch(`/admin/queue/${cleanId}/start`);

        return {
            success: true,
            message: res.message || 'Consultation started successfully.',
            data: res.data
        };

    } catch (err) {
        return {
            success: false,
            message: err.message || 'Unable to start consultation.'
        };
    }
  },


  /**
 * Staff Action: Complete Patient Visit
 */
  async completeVisit(queueId) {
      const cleanId = String(queueId || '').trim();

      if (!cleanId) {
          return {
              success: false,
              message: 'Invalid queue ID.'
          };
      }

      try {
          const res = await Api.patch(`/admin/queue/${cleanId}/complete`);

          return {
              success: true,
              message: res.message || 'Patient visit completed successfully.',
              data: res.data
          };

      } catch (err) {
          return {
              success: false,
              message: err.message || 'Unable to complete this visit.'
          };
      }
  },
  
  async getActivePatient() {
      const res = await Api.get('/admin/queue/active');
      const activePatient = res.data.activePatient;

      if (!activePatient) return null;

      return {
          id: activePatient.publicId,
          publicId: activePatient.publicId,
          queueNumber: `Q-${String(activePatient.queueNumber).padStart(3, '0')}`,
          studentName: activePatient.student.name,
          matricNo: activePatient.student.matricNumber,
          doctorName: activePatient.assignedClinic.name,
          serviceName: activePatient.assignedClinic.name,
          room: activePatient.assignedClinic.consultingRoom,
          status: activePatient.status === 'called'
              ? APP_CONFIG.QUEUE_STATUS.CALLED
              : activePatient.status === 'in_progress'
                  ? APP_CONFIG.QUEUE_STATUS.IN_PROGRESS
                  : activePatient.status
      };
  }
};
