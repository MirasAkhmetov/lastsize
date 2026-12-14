'use client';

import { ApiError, apiRequest } from '@lastsize/contracts';
import { Button, useToast } from '@lastsize/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

/** Puts a refund the bank kept refusing back in the queue, after the cause was fixed. */
export function RefundRetry({ refundId }: { refundId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, setPending] = useState(false);

  async function retry() {
    setPending(true);
    try {
      await apiRequest('POST', `/admin/refunds/${refundId}/retry`);
      toast({ title: 'Возврат снова в очереди' });
      router.refresh();
    } catch (caught) {
      toast({
        title:
          caught instanceof ApiError
            ? (caught.problem?.detail ?? 'Не получилось')
            : 'Нет соединения с сервером',
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <Button
      size="sm"
      variant="ghost"
      className="justify-self-start"
      disabled={pending}
      onClick={() => void retry()}
    >
      Отправить возврат ещё раз
    </Button>
  );
}
