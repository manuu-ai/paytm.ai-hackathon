import './globals.css';
import Link from 'next/link';
import type { ReactNode } from 'react';

export const metadata = { title: 'Moment Cover | Paytm Build for India', description: 'Insurance at the moment of need' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <div className="brand"><span className="pay">pay</span><span className="tm">tm</span> <b>Moment Cover</b></div>
          <nav><Link href="/">Customer app</Link><Link href="/simulator">Business simulator</Link><Link href="/ops">Ops console</Link></nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
