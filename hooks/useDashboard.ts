'use client';

import { useQuery } from '@tanstack/react-query';
import type { MonthView } from '@/lib/services/budget/budget';

async function fetchDashboardData(month?: number, year?: number): Promise<MonthView> {
  const params = new URLSearchParams();
  if (month !== undefined) params.append('month', month.toString());
  if (year !== undefined) params.append('year', year.toString());

  const response = await fetch(`/api/dashboard?${params}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw new Error('Failed to fetch dashboard data');
  }

  return response.json();
}

export function useDashboard(month?: number, year?: number) {
  return useQuery({
    queryKey: ['dashboard', month, year],
    queryFn: () => fetchDashboardData(month, year),
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}
