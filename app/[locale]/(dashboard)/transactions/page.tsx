'use client';

import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, AnalyticsUpIcon, Calendar01Icon, Cancel01Icon, Download01Icon, Loading02Icon, Search01Icon } from "@hugeicons/core-free-icons";
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { TransactionForm } from '@/components/forms/TransactionForm';
import { TransactionList } from '@/components/transactions/TransactionList';
import { AnnualTransactionList } from '@/components/transactions/AnnualTransactionList';
import {
  useTransactions,
  useAnnualTransactions,
  useTransactionSearch,
  useCreateTransaction,
  useUpdateTransaction,
  useDeleteTransaction,
  type TransactionDeleteRequest,
} from '@/hooks/useTransactions';
import { useCategories } from '@/hooks/useCategories';
import { usePartnerInfo } from '@/hooks/usePartner';
import { TransactionFormData, TransactionWithCategory } from '@/types';
import { useCurrentLocale, useI18n } from '@/locales/client';
import { useSession } from '@/lib/auth-client';
import { useUserCurrency } from '@/lib/currency-utils';
import { getCategoryDisplayName } from '@/lib/category-utils';
import { downloadMonthExcel, type ExcelRow } from '@/lib/excel-export';
import { PageHeader } from '@/components/shared/PageHeader';
import { MonthSwitcher } from '@/components/shared/MonthSwitcher';
import { useMonthCursor } from '@/hooks/useMonthCursor';

export default function TransactionsPage() {
  const t = useI18n();
  const currentLocale = useCurrentLocale();
  const locale = currentLocale === 'fr' ? 'fr' : 'en';
  const currency = useUserCurrency();
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<TransactionWithCategory | null>(null);
  const [activeTab, setActiveTab] = useState('monthly');
  const [isExporting, setIsExporting] = useState(false);
  const { month, year, setCursor, isPlanned } = useMonthCursor();
  // `search` is the box, updated on every keystroke; `query` is what gets searched, once
  // typing pauses, so "netflix" is one request rather than seven.
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const next = search.trim();
    if (!next) return;
    const timer = setTimeout(() => setQuery(next), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const updateSearch = (value: string) => {
    setSearch(value);
    // Clearing shouldn't wait for the pause: the month comes back at once.
    if (!value.trim()) setQuery('');
  };
  // Search belongs to the monthly view; the annual tab ignores it.
  const isSearching = activeTab === 'monthly' && query.length > 0;
  const searchResults = useTransactionSearch(isSearching ? query : '');
  const isSearchPending = isSearching && (search.trim() !== query || searchResults.isFetching);
  const searchCount = searchResults.data?.transactions.length ?? 0;

  const { data: session } = useSession();
  const { data: transactionsData, isLoading: isLoadingTransactions, error } = useTransactions(month, year);
  const { data: annualTransactionsData, isLoading: isLoadingAnnualTransactions } = useAnnualTransactions();
  const { data: categoriesData, isLoading: isLoadingCategories } = useCategories();
  const { data: partnerInfo } = usePartnerInfo();

  const createMutation = useCreateTransaction();
  const updateMutation = useUpdateTransaction();
  const deleteMutation = useDeleteTransaction();

  const handleCreateTransaction = (data: TransactionFormData) => {
    createMutation.mutate(data, {
      onSuccess: () => {
        setIsFormOpen(false);
      },
    });
  };

  const handleUpdateTransaction = (data: TransactionFormData) => {
    if (editingTransaction) {
      updateMutation.mutate(
        { id: editingTransaction.id, data },
        {
          onSuccess: () => {
            setEditingTransaction(null);
          },
        }
      );
    }
  };

  const handleEditTransaction = (transaction: TransactionWithCategory) => {
    setEditingTransaction(transaction);
  };

  const handleDeleteTransaction = (request: TransactionDeleteRequest) => {
    deleteMutation.mutate(request);
  };

  const closeEditForm = () => {
    setEditingTransaction(null);
  };

  const handleExport = async () => {
    // Forecast rows stay out of the spreadsheet. An export is a record of what happened,
    // and projected amounts sitting in it unlabelled would read as fact.
    const txns = (transactionsData?.transactions ?? []).filter((tx) => tx.source !== 'projected');
    const rows: ExcelRow[] = txns
      .filter((tx) => tx.category.type === 'income' || tx.category.type === 'expense')
      .map((tx) => ({
        date: new Date(tx.date),
        description: tx.description,
        category: getCategoryDisplayName(tx.category, t),
        type: tx.category.type as 'income' | 'expense',
        amount: Number(tx.amount),
        createdBy: tx.createdBy?.name,
      }));

    if (rows.length === 0) return;

    setIsExporting(true);
    try {
      const exported = new Date(year, month, 1);
      const mm = String(month + 1).padStart(2, '0');
      await downloadMonthExcel({
        filename: `meffin-${year}-${mm}.xlsx`,
        sheetName: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(exported),
        rows,
        currencyCode: currency,
        includeCreatedBy: !!partnerInfo?.partner,
        labels: {
          date: t('transaction_date'),
          description: t('transaction_description'),
          category: t('transaction_category'),
          type: t('export_type_label'),
          amount: t('transaction_amount'),
          createdBy: t('transaction_created_by'),
          income: t('export_type_income'),
          expense: t('export_type_expense'),
          totalIncome: t('export_total_income'),
          totalExpenses: t('export_total_expenses'),
          balance: t('trends_balance'),
        },
      });
    } finally {
      setIsExporting(false);
    }
  };

  if (error) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <Card className="w-full max-w-md">
          <CardContent className="p-6 text-center">
            <p className="text-destructive">{t('transactions_loading_error')}</p>
            <p className="text-sm text-muted-foreground mt-2">
              {t('transactions_login_required')}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const allTransactions = transactionsData?.transactions ?? [];
  const allAnnualTransactions = annualTransactionsData?.transactions ?? [];
  const categories = categoriesData?.categories ?? [];
  const editCategories =
    editingTransaction && !categories.some(category => category.id === editingTransaction.categoryId)
      ? [...categories, editingTransaction.category]
      : categories;
  const exportableCount = allTransactions.filter((tx) => tx.source !== 'projected').length;
  const shownTransactions = isSearching ? searchResults.data?.transactions ?? [] : allTransactions;


  const monthName = (target: Date) =>
    new Intl.DateTimeFormat(locale, { month: 'long' }).format(target);
  const monthLabel = monthName(new Date(year, month, 1));
  const currentMonthLabel = monthName(new Date());
  const goToCurrentMonth = () => {
    const today = new Date();
    setCursor(today.getMonth(), today.getFullYear());
  };

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('transactions_title')}
        description={t('transactions_subtitle')}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            {/* Export saves the month, which isn't what's on screen during a search. */}
            {!isSearching && (
              <Button
                variant="outline"
                onClick={handleExport}
                disabled={isExporting || isLoadingTransactions || exportableCount === 0}
                title={exportableCount === 0 && isPlanned ? t('month_export_planned') : undefined}
                className="w-full cursor-pointer sm:w-auto"
              >
                <HugeiconsIcon icon={Download01Icon} className="mr-2 size-4" />
                {t('export_button')}
              </Button>
            )}
            <Button
              onClick={() => setIsFormOpen(true)}
              className="w-full cursor-pointer shadow-card hover:shadow-lg sm:w-auto"
              disabled={isLoadingCategories || categories.length === 0}
            >
              <HugeiconsIcon icon={Add01Icon} className="mr-2 size-4" />
              {t('transactions_add_button')}
            </Button>
          </div>
        }
      />

      {/* Discrete view toggle */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1 p-1 bg-muted/50 rounded-lg">
          <button
            onClick={() => setActiveTab('monthly')}
            className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all cursor-pointer ${
              activeTab === 'monthly'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <HugeiconsIcon icon={AnalyticsUpIcon} className="h-3.5 w-3.5 inline mr-1.5" />
            {t('transactions_monthly') || 'Monthly'}
          </button>
          <button
            onClick={() => setActiveTab('annual')}
            className={`px-3 py-1.5 text-sm font-medium rounded-md transition-all cursor-pointer ${
              activeTab === 'annual'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <HugeiconsIcon icon={Calendar01Icon} className="h-3.5 w-3.5 inline mr-1.5" />
            {t('transactions_annual') || 'Annual'}
          </button>
        </div>

        {/* Annual transactions have no month context, so the switcher only applies to the
            monthly view — same split the mobile app uses. */}
        {activeTab === 'monthly' && !isSearching && (
          <MonthSwitcher month={month} year={year} onChange={setCursor} />
        )}
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">

        {/* Monthly Transactions Tab */}
        <TabsContent value="monthly" className="mt-0 space-y-6 md:space-y-8">
          <div className="relative">
            <HugeiconsIcon
              icon={isSearchPending ? Loading02Icon : Search01Icon}
              className={`pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground ${isSearchPending ? 'animate-spin' : ''}`}
            />
            <Input
              type="search"
              value={search}
              onChange={(event) => updateSearch(event.target.value)}
              onKeyDown={(event) => event.key === 'Escape' && updateSearch('')}
              placeholder={t('transactions_search_placeholder')}
              aria-label={t('transactions_search_placeholder')}
              autoComplete="off"
              // The browser's own clear button only exists in some browsers; ours is below.
              className="h-10 px-9 [&::-webkit-search-cancel-button]:appearance-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => updateSearch('')}
                aria-label={t('transactions_search_clear')}
                className="absolute right-2 top-1/2 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <HugeiconsIcon icon={Cancel01Icon} className="size-4" />
              </button>
            )}
          </div>

          {isPlanned && !isSearching && !isLoadingTransactions && allTransactions.length > 0 && (
            <button
              onClick={goToCurrentMonth}
              className="cursor-pointer text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              {t('month_edit_in', { month: currentMonthLabel })}
            </button>
          )}

          {(isSearching ? searchResults.isLoading : isLoadingTransactions) ? (
            <div className="space-y-6 md:space-y-8">
              {[1, 2].map(i => (
                <div key={i} className="rounded-xl border border-border bg-card shadow-card animate-pulse">
                  <div className="p-4 md:p-6">
                    <div className="flex items-center justify-between mb-4 md:mb-6">
                      <div className="h-5 md:h-6 bg-muted rounded w-28 md:w-32" />
                      <div className="h-5 md:h-6 bg-muted rounded-full w-16 md:w-20" />
                    </div>
                    <div className="space-y-2 md:space-y-3">
                      {[1, 2, 3].map(j => (
                        <div key={j} className="flex items-center justify-between p-3 md:p-4 rounded-lg bg-muted/20">
                          <div className="flex items-center gap-3 md:gap-4">
                            <div className="w-8 h-8 md:w-10 md:h-10 bg-muted rounded-lg" />
                            <div>
                              <div className="h-3 md:h-4 bg-muted rounded w-20 md:w-24 mb-1 md:mb-2" />
                              <div className="h-2 md:h-3 bg-muted rounded w-12 md:w-16" />
                            </div>
                          </div>
                          <div className="h-4 md:h-6 bg-muted rounded w-12 md:w-16" />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : isSearching && (searchResults.isError || searchCount === 0) ? (
            <p role="status" className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground shadow-card">
              {searchResults.isError ? t('transactions_search_error') : t('transactions_search_none', { query })}
            </p>
          ) : (
            <div className={`space-y-6 transition-opacity md:space-y-8 ${searchResults.isPlaceholderData && isSearching ? 'opacity-60' : ''}`}>
              {isSearching && (
                <p role="status" className="text-sm text-muted-foreground">
                  {searchResults.data?.truncated
                    ? t('transactions_search_truncated')
                    : searchCount === 1
                      ? t('transactions_search_result')
                      : t('transactions_search_results', { count: searchCount })}
                </p>
              )}
              {/* While searching, an empty section would say "nothing this month", which
                  isn't what was asked, so only sections with matches show. */}
              {(['income', 'expense'] as const)
                .filter(type => !isSearching || shownTransactions.some(tx => tx.category.type === type))
                .map(type => (
                  <TransactionList
                    key={type}
                    transactions={shownTransactions}
                    type={type}
                    onEdit={handleEditTransaction}
                    onDelete={handleDeleteTransaction}
                    isDeleting={deleteMutation.isPending}
                    hasPartner={!!partnerInfo?.partner}
                    currentUserId={session?.user?.id}
                    isPlanned={isPlanned && !isSearching}
                    monthLabel={monthLabel}
                  />
                ))}
            </div>
          )}
        </TabsContent>

        {/* Annual Transactions Tab */}
        <TabsContent value="annual" className="mt-0 space-y-6 md:space-y-8">
          {isLoadingAnnualTransactions ? (
            <div className="space-y-6 md:space-y-8">
              <div className="rounded-xl border border-border bg-card shadow-card animate-pulse">
                <div className="p-4 md:p-6">
                  <div className="flex items-center justify-between mb-4 md:mb-6">
                    <div className="h-5 md:h-6 bg-muted rounded w-28 md:w-32" />
                    <div className="h-5 md:h-6 bg-muted rounded-full w-16 md:w-20" />
                  </div>
                  <div className="space-y-2 md:space-y-3">
                    {[1, 2].map(j => (
                      <div key={j} className="flex items-center justify-between p-3 md:p-4 rounded-lg bg-muted/20">
                        <div className="flex items-center gap-3 md:gap-4">
                          <div className="w-8 h-8 md:w-10 md:h-10 bg-muted rounded-lg" />
                          <div>
                            <div className="h-3 md:h-4 bg-muted rounded w-20 md:w-24 mb-1 md:mb-2" />
                            <div className="h-2 md:h-3 bg-muted rounded w-12 md:w-16" />
                          </div>
                        </div>
                        <div className="h-4 md:h-6 bg-muted rounded w-12 md:w-16" />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <AnnualTransactionList
              transactions={allAnnualTransactions}
              onEdit={handleEditTransaction}
              onDelete={handleDeleteTransaction}
              isDeleting={deleteMutation.isPending}
              hasPartner={!!partnerInfo?.partner}
              currentUserId={session?.user?.id}
            />
          )}
        </TabsContent>
      </Tabs>

      {/* Transaction Form Modals */}
      <TransactionForm
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        onSubmit={handleCreateTransaction}
        categories={categories}
        mode="create"
        isSubmitting={createMutation.isPending}
      />

      {editingTransaction && (
        <TransactionForm
          isOpen={true}
          onClose={closeEditForm}
          onSubmit={handleUpdateTransaction}
          categories={editCategories}
          initialData={{
            description: editingTransaction.description,
            amount: Number(editingTransaction.amount),
            categoryId: editingTransaction.categoryId,
            date: new Date(editingTransaction.date),
            isPrivate: editingTransaction.isPrivate,
            repeatType: editingTransaction.repeatType,
            endDate: editingTransaction.endDate ? new Date(editingTransaction.endDate) : null,
          }}
          mode="edit"
          isSubmitting={updateMutation.isPending}
        />
      )}
    </div>
  );
}
