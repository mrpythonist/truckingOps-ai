'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { SiteFooter } from '../../components/SiteNav';
import { SiteNav } from '../../components/SiteNav';

const mainStyle: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  margin: '0 auto',
  maxWidth: 960,
  padding: '0 1rem',
};

interface KbArticle {
  id: string;
  slug: string;
  title: string;
  category: string;
}

const CATEGORIES = ['general', 'onboarding', 'integration', 'billing', 'incident', 'feedback'];

export default function KbPage() {
  const [articles, setArticles] = useState<KbArticle[]>([]);
  const [category, setCategory] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    async function load(): Promise<void> {
      try {
        const query = category ? `?category=${encodeURIComponent(category)}` : '';
        const res = await apiFetch(`/v1/kb${query}`);
        if (!res.ok) throw new Error('Request failed');
        setArticles((await res.json()).data as KbArticle[]);
      } catch {
        setError('Could not load the knowledge base. The API may be down.');
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [category]);

  return (
    <>
      <SiteNav />
      <main style={mainStyle}>
        <h1>Knowledge base</h1>
        <p>How-to articles for getting set up and using TruckingOps AI.</p>
        <label>
          Category
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            style={{ display: 'block', marginTop: '0.25rem', padding: '0.5rem' }}
          >
            <option value="">All categories</option>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        {loading ? (
          <p>Loading articles…</p>
        ) : error ? (
          <p style={{ color: '#b00020' }}>{error}</p>
        ) : articles.length === 0 ? (
          <p>No articles published yet.</p>
        ) : (
          <ul>
            {articles.map((a) => (
              <li key={a.id}>
                <Link href={`/kb/${a.slug}`}>{a.title}</Link> ({a.category})
              </li>
            ))}
          </ul>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
