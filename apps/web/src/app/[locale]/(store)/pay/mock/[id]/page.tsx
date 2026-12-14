import type { Metadata } from 'next';
import { setRequestLocale } from 'next-intl/server';
import { MockBankPage } from '@/components/store/mock-bank-page';

export const metadata: Metadata = { robots: { index: false }, referrer: 'no-referrer' };

/** The test bank's payment page (PAYMENTS_PROVIDER=mock); the API answers 404 otherwise. */
export default async function MockBank({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  return (
    <div className="mx-auto max-w-md py-10">
      <MockBankPage id={id} />
    </div>
  );
}
