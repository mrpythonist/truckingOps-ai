import Script from 'next/script';

/**
 * Analytics integration point. Nothing is loaded unless an analytics
 * provider is configured in the environment:
 *
 * - Plausible: NEXT_PUBLIC_ANALYTICS_PROVIDER=plausible and
 *   NEXT_PUBLIC_PLAUSIBLE_DOMAIN=truckingops.example.com
 * - Google Analytics 4: NEXT_PUBLIC_ANALYTICS_PROVIDER=ga4 and
 *   NEXT_PUBLIC_GA4_ID=G-XXXXXXXXXX
 *
 * With neither set (the default), no analytics script is loaded and no
 * visitor data is collected. This is deliberate: analytics is an
 * integration, not a silent default.
 */
export function Analytics() {
  const provider = process.env.NEXT_PUBLIC_ANALYTICS_PROVIDER;
  if (provider === 'plausible' && process.env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN) {
    return (
      <Script
        defer
        data-domain={process.env.NEXT_PUBLIC_PLAUSIBLE_DOMAIN}
        src="https://plausible.io/js/script.js"
      />
    );
  }
  if (provider === 'ga4' && process.env.NEXT_PUBLIC_GA4_ID) {
    const id = process.env.NEXT_PUBLIC_GA4_ID;
    return (
      <>
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${id}`} />
        <Script id="ga4-init">
          {`window.dataLayer = window.dataLayer || []; function gtag(){dataLayer.push(arguments);} gtag('js', new Date()); gtag('config', '${id}');`}
        </Script>
      </>
    );
  }
  return null;
}
