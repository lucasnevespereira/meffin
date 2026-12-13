'use client';

import { useQuery, useMutation, useQueryClient, UseQueryResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import { TransactionWithCategory, TransactionFormData } from '@/types';
import { useI18n } from '@/locales/client';

// Helper function to extract user-friendly error messages
function getErrorMessage(error: Error, t: ReturnType<typeof useI18n>): string {
  // Handle structured error responses from our API
  if (error.message) {
    try {
      const errorData = JSON.parse(error.message);
      
      if (Array.isArray(errorData)) {
        // Handle Zod validation errors array
        const messages = errorData
          .filter(err => err.message) // Only include errors with messages
          .map(err => {
            const fieldName = err.path?.[err.path.length - 1];
            return fieldName ? `${fieldName}: ${err.message}` : err.message;
          })
          .join(', ');
        return messages || t('validation_error') || 'Validation failed';
      }
      
      if (typeof errorData === 'object' && errorData.error) {
        return errorData.error;
      }
      
      if (typeof errorData === 'string') {
        return errorData;
      }
    } catch {
      // Not JSON, treat as regular error message
      return error.message;
    }
  }
  
  // Ultimate fallback
  return t('transaction_update_error') || 'An unexpected error occurred';
}

async function fetchTransactions(month?: number, year?: number): Promise<{ transactions: TransactionWithCategory[] }> {
  const params = new URLSearchParams();
  if (month !== undefined) params.append('month', month.toString());
  if (year !== undefined) params.append('year', year.toString());

  const response = await fetch(`/api/transactions?${params}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    throw new Error('Failed to fetch transactions');
  }

  return response.json();
}

async function fetchAnnualTransactions(): Promise<{ transactions: TransactionWithCategory[] }> {
  const response = await fetch('/api/transactions?annual=true', {
    credentials: 'include',
  });

  if (!response.ok) {
    throw new Error('Failed to fetch annual transactions');
  }

  return response.json();
}

async function createTransaction(data: TransactionFormData): Promise<{transaction: TransactionWithCategory}> {
  const response = await fetch('/api/transactions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    credentials: 'include',
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({ error: 'Failed to create transaction' }));
    throw new Error(errorData.error || 'Failed to create transaction');
  }

  return response.json();
}

async function updateTransaction(id: string, data: TransactionFormData): Promise<{transaction: TransactionWithCategory}> {
  const response = await fetch(`/api/transactions/${id}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    credentials: 'include',
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({ error: 'Failed to update transaction' }));
    throw new Error(errorData.error || 'Failed to update transaction');
  }

  return response.json();
}

export type TransactionDeleteScope = 'occurrence' | 'future';

export type TransactionDeleteRequest = {
  id: string;
  scope?: TransactionDeleteScope;
};

async function deleteTransaction({
  id,
  scope,
}: TransactionDeleteRequest): Promise<{ success: boolean }> {
  const query = scope ? `?scope=${scope}` : '';
  const response = await fetch(`/api/transactions/${id}${query}`, {
    method: 'DELETE',
    credentials: 'include',
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({ error: 'Failed to delete transaction' }));
    throw new Error(errorData.error || 'Failed to delete transaction');
  }

  return response.json();
}

export function useTransactions(month?: number, year?: number) {
  return useQuery({
    queryKey: ['transactions', month, year],
    queryFn: () => fetchTransactions(month, year),
    staleTime: 5 * 60 * 1000, // 5 minutes
  }) as UseQueryResult<{ transactions: TransactionWithCategory[] }>;
}

export type TransactionSearch = { query: string; categoryId: string | null };

type SearchResponse = {
  transactions: TransactionWithCategory[];
  count: number;
  truncated: boolean;
  totals: { income: number; expense: number };
};

async function searchTransactions({ query, categoryId }: TransactionSearch): Promise<SearchResponse> {
  const params = new URLSearchParams();
  if (query) params.set('q', query);
  if (categoryId) params.set('category', categoryId);
  const response = await fetch(`/api/transactions?${params}`, { credentials: 'include' });

  if (!response.ok) {
    throw new Error('Failed to search transactions');
  }

  return response.json();
}

/** Searches every month. Idle while there's neither text nor a category. */
export function useTransactionSearch(search: TransactionSearch) {
  return useQuery({
    // Under 'transactions', so creating, editing or deleting refreshes results too.
    queryKey: ['transactions', 'search', search.query, search.categoryId],
    queryFn: () => searchTransactions(search),
    enabled: search.query.length > 0 || search.categoryId !== null,
    staleTime: 60 * 1000,
    // Keep the last results on screen while the next query loads, instead of a skeleton
    // flashing every time typing pauses. Not across a cleared search, though: a new search
    // shouldn't open on the old one's results.
    placeholderData: (previous, previousQuery) => {
      const [, , previousText, previousCategory] = previousQuery?.queryKey ?? [];
      return previousText || previousCategory ? previous : undefined;
    },
  });
}

export function useAnnualTransactions() {
  return useQuery({
    queryKey: ['transactions', 'annual'],
    queryFn: fetchAnnualTransactions,
    staleTime: 5 * 60 * 1000, // 5 minutes
  }) as UseQueryResult<{ transactions: TransactionWithCategory[] }>;
}

export function useCreateTransaction() {
  const queryClient = useQueryClient();
  const t = useI18n();

  return useMutation({
    mutationFn: createTransaction,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
      toast.success(t('transaction_created_success'));
    },
    onError: (error: Error) => {
      console.error('Create transaction error:', error);
      const friendlyMessage = getErrorMessage(error, t);
      toast.error(friendlyMessage);
    },
  });
}

export function useUpdateTransaction() {
  const queryClient = useQueryClient();
  const t = useI18n();

  return useMutation({
    mutationFn: ({ id, data }: { id: string; data: TransactionFormData }) =>
      updateTransaction(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
      toast.success(t('transaction_updated_success'));
    },
    onError: (error: Error) => {
      console.error('Update transaction error:', error);
      const friendlyMessage = getErrorMessage(error, t);
      toast.error(friendlyMessage);
    },
  });
}

export function useDeleteTransaction() {
  const queryClient = useQueryClient();
  const t = useI18n();

  return useMutation({
    mutationFn: deleteTransaction,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['history'] });
      toast.success(t('transaction_deleted_success'));
    },
    onError: (error: Error) => {
      console.error('Delete transaction error:', error);
      const friendlyMessage = getErrorMessage(error, t);
      toast.error(friendlyMessage);
    },
  });
}
