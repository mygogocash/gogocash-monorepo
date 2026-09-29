import {
  DashboardStatsResponse,
  DashboardSummaryResponse,
  DashboardInsightsResponse,
  DashboardInsightRange,
} from "@/types/api";
import {
  decodeDashboardStats,
  decodeDashboardSummary,
  decodeDashboardInsights,
} from "@/lib/api/client/dashboardDecoders";
import { UsersApi } from "@/lib/api/client/users";

export class DashboardApi extends UsersApi {
  // Dashboard stats (user counts for homepage)
  async getDashboardStats(token?: string): Promise<DashboardStatsResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const endpoint = this.isRealApi
      ? "/admin/dashboard/stats"
      : "/dashboard/stats";
    const response = await this.request<unknown>(endpoint, {
      method: "GET",
      headers,
    });
    return decodeDashboardStats(response);
  }

  // Dashboard summary (management insights: conversion + withdraw aggregates)
  async getDashboardSummary(token?: string): Promise<DashboardSummaryResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const endpoint = this.isRealApi
      ? "/admin/dashboard/summary"
      : "/dashboard/summary";
    const response = await this.request<unknown>(endpoint, {
      method: "GET",
      headers,
    });
    return decodeDashboardSummary(response);
  }

  async getDashboardInsights(
    params: { range?: DashboardInsightRange | string } = {},
    token?: string,
  ): Promise<DashboardInsightsResponse> {
    const headers: Record<string, string> = {};
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const q = new URLSearchParams();
    if (params.range) q.set("range", params.range);
    const qs = q.toString();
    const endpoint = this.isRealApi
      ? "/admin/dashboard/insights"
      : "/dashboard/insights";
    const response = await this.request<unknown>(
      qs ? `${endpoint}?${qs}` : endpoint,
      { method: "GET", headers },
    );
    return decodeDashboardInsights(response);
  }
}
