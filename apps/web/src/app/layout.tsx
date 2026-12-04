import type { Metadata } from 'next';
import { Analytics } from '../components/Analytics';

export const metadata: Metadata = {
  title: {
    default: 'TruckingOps AI — Agentic load-to-invoice operations for US carriers',
    template: '%s — TruckingOps AI',
  },
  description:
    'An AI workforce for US trucking carriers with 10 to 50 trucks: rate confirmations become loads, documents get matched, invoices get prepared — with a human approving every consequential action.',
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'),
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        {children}
        <Analytics />
      </body>
    </html>
  );
}
