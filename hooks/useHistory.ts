'use client';

import { useQuery, UseQueryResult } from '@tanstack/react-query';

export type HistoryPoint = {
  month: number; // 0-11
  year: number;
  income: number;
  expenses: number;
  balance: number;
};

async function fetchHistory(months: number, future: number): Promise<{ history: HistoryPoint[] }> {
  const now = new Date();
  const params = new URLSearchParams({
    months: String(months),
    future: String(future),
    month: String(now.getMonth()),
    year: String(now.getFullYear()),
  });
  const response = await fetch(`/api/history?${params}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw new Error('Failed to fetch history');
  }

  return response.json();
}

export function useHistory(months: number, future = 0) {
  return useQuery({
    queryKey: ['history', months, future],
    queryFn: () => fetchHistory(months, future),
    staleTime: 5 * 60 * 1000,
  }) as UseQueryResult<{ history: HistoryPoint[] }>;
}
