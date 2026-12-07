'use client';

import { use, useEffect, useState } from 'react';
import { apiFetch } from '../../../lib/api';
import { SiteFooter } from '../../../components/SiteNav';
import { SiteNav } from '../../../components/SiteNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

interface KbArticle {
  slug: string;
  title: string;
  body: string;
  category: string;
  published_at: string | null;
}

export default function KbArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  const [article, setArticle] = useState<KbArticle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function load(): Promise<void> {
      try {
        const res = await apiFetch(`/v1/kb/${encodeURIComponent(slug)}`);
        if (res.status === 404) {
          setError('This article does not exist or is not published yet.');
          return;
        }
        if (!res.ok) throw new Error('Request failed');
        setArticle((await res.json()).data as KbArticle);
      } catch {
        setError('Could not load the article. The API may be down.');
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [slug]);

  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        {loading ? (
          <p>Loading article…</p>
        ) : error ? (
          <p style={{ color: '#b00020' }}>{error}</p>
        ) : article ? (
          <>
            <h1>{article.title}</h1>
            <p style={{ color: '#555' }}>
              {article.category}
              {article.published_at ? ` · Published ${article.published_at.slice(0, 10)}` : ''}
            </p>
            <div style={{ whiteSpace: 'pre-wrap' }}>{article.body}</div>
          </>
        ) : null}
      </main>
      <SiteFooter />
    </>
  );
}
