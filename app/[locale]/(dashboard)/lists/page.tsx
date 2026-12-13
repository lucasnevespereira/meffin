'use client';

import { HugeiconsIcon } from "@hugeicons/react";
import { Add01Icon, CheckListIcon, CircleIcon, ShoppingCart01Icon } from "@hugeicons/core-free-icons";
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { useCurrentLocale, useI18n } from '@/locales/client';
import { useSession } from '@/lib/auth-client';
import { useFormatCurrency } from '@/lib/currency-utils';
import { useLists, useCreateList, useUpdateList } from '@/hooks/useLists';
import { useCategories } from '@/hooks/useCategories';
import { ListForm, ListFormData } from '@/components/forms/ListForm';
import { ListWithItems } from '@/types';
import Link from 'next/link';
import { PageHeader } from '@/components/shared/PageHeader';

export default function ListsPage() {
  const t = useI18n();
  const currentLocale = useCurrentLocale();
  const locale = currentLocale === 'fr' ? 'fr' : 'en';
  const { data: session, isPending: isSessionPending } = useSession();
  const formatCurrency = useFormatCurrency();
  const { data: listsData, isLoading, error } = useLists();
  const { data: categoriesData } = useCategories();
  const createListMutation = useCreateList();
  const updateListMutation = useUpdateList();

  const [isListFormOpen, setIsListFormOpen] = useState(false);
  const [editingList, setEditingList] = useState<ListWithItems | null>(null);

  const handleCreateList = () => {
    setEditingList(null);
    setIsListFormOpen(true);
  };


  const handleSubmitList = (data: ListFormData) => {
    if (editingList) {
      updateListMutation.mutate(
        { id: editingList.id, data },
        {
          onSuccess: () => {
            setIsListFormOpen(false);
            setEditingList(null);
          },
        }
      );
    } else {
      createListMutation.mutate(data, {
        onSuccess: () => {
          setIsListFormOpen(false);
        },
      });
    }
  };

  const handleCloseListForm = () => {
    setIsListFormOpen(false);
    setEditingList(null);
  };

  const lists = listsData?.lists || [];

  // Signed-out visitors never get here (middleware redirects), so this only covers an
  // expired session. Without the pending check it flashed on every load.
  if (!session && !isSessionPending) {
    return (
      <div className="text-center py-12 md:py-16">
        <p className="text-muted-foreground">{t('lists_login_required')}</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center py-12 md:py-16">
        <p className="text-muted-foreground">{t('lists_loading_error')}</p>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="space-y-4 md:space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="h-8 bg-muted rounded w-48 animate-pulse"></div>
            <div className="h-5 bg-muted rounded w-64 mt-2 animate-pulse"></div>
          </div>
          <div className="h-10 w-32 bg-muted rounded animate-pulse"></div>
        </div>

        <div className="grid gap-4 md:gap-6 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="rounded-xl border border-border bg-card shadow-card animate-pulse">
              <div className="p-4 md:p-6">
                <div className="h-6 bg-muted rounded w-3/4 mb-2"></div>
                <div className="h-4 bg-muted rounded w-1/2 mb-4"></div>
                <div className="space-y-2">
                  <div className="h-4 bg-muted rounded w-full"></div>
                  <div className="h-4 bg-muted rounded w-2/3"></div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 md:space-y-6">
      <PageHeader
        title={t('lists_title')}
        description={t('lists_subtitle')}
        actions={
          <Button
            onClick={handleCreateList}
            className="w-full cursor-pointer shadow-card hover:shadow-lg sm:w-auto"
          >
            <HugeiconsIcon icon={Add01Icon} className="mr-2 size-4" />
            {t('lists_create')}
          </Button>
        }
      />

      {/* Lists Grid */}
      {lists.length === 0 ? (
        <div className="text-center py-12 md:py-16">
          <div className="w-16 h-16 md:w-20 md:h-20 bg-muted/50 rounded-full flex items-center justify-center mx-auto mb-4 md:mb-6">
            <HugeiconsIcon icon={CheckListIcon} className="h-8 w-8 md:h-10 md:w-10 text-muted-foreground" />
          </div>
          <h3 className="text-lg md:text-xl font-semibold mb-2">
            {t('lists_empty_title') || 'No lists yet'}
          </h3>
          <p className="text-muted-foreground mb-6 max-w-md mx-auto">
            {t('lists_empty_description') || 'Create your first shopping list to start organizing your potential purchases.'}
          </p>
          <Button onClick={handleCreateList} className="cursor-pointer">
            <HugeiconsIcon icon={Add01Icon} className="h-4 w-4 mr-2" />
            {t('lists_create_first') || 'Create your first list'}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6 xl:grid-cols-3">
          {lists.map((list) => (
            <Link
              key={list.id}
              href={`/${locale}/lists/${list.id}`}
              className="group block"
            >
              <Card className="h-full transition-all duration-200 hover:shadow-lg hover:border-primary/20 cursor-pointer">
                <CardContent className="p-4 md:p-6">
                  {/* Header with color indicator */}
                  <div className="flex items-start gap-3 mb-4">
                    <div
                      className="w-4 h-4 rounded-full shrink-0 mt-1"
                      style={{ backgroundColor: list.color }}
                    />
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold text-lg md:text-xl truncate group-hover:text-primary transition-colors">
                        {list.title}
                      </h3>
                      {list.description && (
                        <p className="text-sm text-muted-foreground mt-1 line-clamp-2">
                          {list.description}
                        </p>
                      )}
                    </div>
                    {list.isShared && (
                      <div className="flex items-center gap-1 shrink-0">
                        <div className="w-6 h-6 rounded-full bg-primary/10 flex items-center justify-center">
                          <span className="text-xs font-medium text-primary">👥</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Progress */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">
                        {t('lists_progress') || 'Progress'}
                      </span>
                      <span className="font-medium">
                        {list.checkedCount}/{list.itemCount}{' '}
                        {list.itemCount === 1 ? t('lists_detail_item') : t('lists_detail_items_plural')}
                      </span>
                    </div>

                    <div className="w-full bg-muted/50 rounded-full h-2">
                      <div
                        className="h-2 rounded-full bg-gradient-to-r from-primary to-primary/80 transition-all duration-300"
                        style={{
                          width: `${list.itemCount > 0 ? (list.checkedCount / list.itemCount) * 100 : 0}%`
                        }}
                      />
                    </div>

                    {/* Stats */}
                    <div className="grid grid-cols-2 gap-4 pt-2 border-t border-border/50">
                      <div className="text-center">
                        <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                          <HugeiconsIcon icon={CircleIcon} className="h-3 w-3" />
                          <span className="text-xs font-medium">
                            {t('lists_remaining') || 'Remaining'}
                          </span>
                        </div>
                        <div className="font-semibold">
                          {list.itemCount - list.checkedCount}
                        </div>
                      </div>

                      <div className="text-center">
                        <div className="flex items-center justify-center gap-1 text-muted-foreground mb-1">
                          <HugeiconsIcon icon={ShoppingCart01Icon} className="h-3 w-3" />
                          <span className="text-xs font-medium">
                            {t('lists_estimated') || 'Estimated'}
                          </span>
                        </div>
                        <div className="font-semibold">
                          {formatCurrency(list.totalEstimatedPrice)}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Footer */}
                  <div className="flex items-center justify-between mt-4 pt-3 border-t border-border/50">
                    <div className="text-xs text-muted-foreground">
                      {t('lists_updated')} {new Intl.DateTimeFormat(locale, {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      }).format(new Date(list.updatedAt))}
                    </div>
                    {list.createdBy && (
                      <div className="text-xs text-muted-foreground">
                        {t('lists_by') || 'by'} {list.createdBy.name}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {/* List Form Modal */}
      <ListForm
        isOpen={isListFormOpen}
        onClose={handleCloseListForm}
        onSubmit={handleSubmitList}
        categories={categoriesData?.categories || []}
        initialData={editingList || undefined}
        mode={editingList ? 'edit' : 'create'}
        isSubmitting={createListMutation.isPending || updateListMutation.isPending}
      />
    </div>
  );
}
