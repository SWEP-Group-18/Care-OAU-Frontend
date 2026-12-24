/**
 * Care-OAU - Admin Dashboard API Service
 * Handles dashboard overview, active patient, pending appointments
 * and doctor workloads.
 */

import { Api } from './api-client.js';

export const DashboardService = {

    /**
     * Fetches all admin dashboard data from the backend.
     * Calls GET /admin/dashboard.
     */
    async getAdminDashboard() {
        const res = await Api.get('/admin/dashboard');

        return res?.data?.dashboard || res?.data;
    }

};