'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X, Shield } from 'lucide-react';

const SUPER_ADMIN_EMAILS = [
  'tiuss168@gmail.com',
  'creativecortex168@gmail.com',
  'admin@example.com',
];

const SpotifyIcon = ({ className = "w-4 h-4" }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.899 4.62-1.02 8.52-.6 11.64 1.32.36.18.48.66.301 1.019zm1.441-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141 C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.242 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.18-1.2-.18-1.38-.72-.18-.6.18-1.2.72-1.38 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z"/>
  </svg>
);

export function SiteHeader() {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    let unsubscribe: (() => void) | undefined;

    // Dynamically import Firebase Auth on the client side only
    // to avoid SSR crashes (e.g. ReferenceError: WeakRef is not defined) in Cloudflare Workers
    Promise.all([
      import('@/lib/firebase'),
      import('firebase/auth'),
    ])
      .then(([{ auth }, { onAuthStateChanged }]) => {
        unsubscribe = onAuthStateChanged(auth, (user) => {
          if (user) {
            setIsLoggedIn(true);
            const email = (user.email || '').toLowerCase();
            setIsAdmin(SUPER_ADMIN_EMAILS.includes(email));
          } else {
            setIsLoggedIn(false);
            setIsAdmin(false);
          }
        });
      })
      .catch((err) => {
        console.warn('SiteHeader auth load error:', err);
      });

    return () => {
      if (unsubscribe) unsubscribe();
    };
  }, []);

  return (
    <header className="fixed top-0 left-0 right-0 z-50 px-4 py-3 max-w-6xl mx-auto w-full">
      <div className="flex items-center justify-between bg-white/95 backdrop-blur-md px-4 py-2.5 rounded-2xl border border-gray-200 shadow-md">
        <Link href="/" className="flex items-center gap-2.5">
          <img src="/logo.png" alt="Theta Indigo Blueprint" className="h-8 w-auto object-contain" />
          <span className="font-bold text-slate-900 text-base md:text-lg tracking-tight">Theta Indigo</span>
        </Link>

        {/* Desktop Navigation */}
        <nav className="hidden md:flex items-center gap-5 text-sm font-semibold text-slate-800">
          <Link
            href="/"
            className={`hover:text-indigo-600 transition-colors ${pathname === '/' ? 'text-indigo-600 font-bold' : ''}`}
          >
            🏠 Beranda
          </Link>
          <Link
            href="/blog"
            className={`hover:text-indigo-600 transition-colors ${pathname.startsWith('/blog') ? 'text-indigo-600 font-bold' : ''}`}
          >
            📖 Blog &amp; Artikel
          </Link>
          <Link
            href="/kalender"
            className={`hover:text-indigo-600 transition-colors flex items-center gap-1 ${pathname.startsWith('/kalender') ? 'text-indigo-600 font-bold' : ''}`}
          >
            🗓️ Kalender Wuku
          </Link>
          <Link
            href="/dashboard"
            className={`hover:text-indigo-600 transition-colors ${pathname.startsWith('/dashboard') ? 'text-indigo-600 font-bold' : ''}`}
          >
            🔮 Analisis
          </Link>
          <a
            href="https://open.spotify.com/show/0whUj302E27xXwnhzVAe2Z"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-emerald-500/10 text-emerald-700 border border-emerald-500/30 hover:bg-emerald-600 hover:text-white font-bold transition-all text-xs"
          >
            <SpotifyIcon className="w-4 h-4 text-emerald-600 group-hover:text-white" />
            Podcast Spotify
          </a>

          {isAdmin && (
            <Link
              href="/admin"
              className={`flex items-center gap-1 px-3 py-1.5 rounded-xl bg-purple-100 text-purple-700 border border-purple-200 hover:bg-purple-200 font-bold transition-colors text-xs ${pathname.startsWith('/admin') ? 'ring-2 ring-purple-400' : ''}`}
            >
              <Shield className="w-3.5 h-3.5 text-purple-600" />
              Admin
            </Link>
          )}

          {isLoggedIn ? (
            <Link
              href="/dashboard"
              className="px-3.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold transition-colors text-xs shadow-sm"
            >
              Dashboard
            </Link>
          ) : (
            <Link
              href="/auth"
              className="px-4 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold transition-colors text-xs shadow-sm"
            >
              Masuk
            </Link>
          )}
        </nav>

        {/* Hamburger Button for Mobile */}
        <button
          type="button"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          className="md:hidden p-2 rounded-xl text-slate-900 hover:bg-gray-100 transition-colors focus:outline-none"
          aria-label="Toggle menu"
        >
          {mobileMenuOpen ? <X className="w-6 h-6 text-slate-900" /> : <Menu className="w-6 h-6 text-slate-900" />}
        </button>
      </div>

        {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="md:hidden mt-2 bg-white rounded-2xl border border-gray-200 p-4 shadow-xl flex flex-col gap-3 text-sm font-medium text-slate-900 animate-in fade-in slide-in-from-top-2 duration-200">
          <Link
            href="/"
            className="py-2 text-slate-900 hover:text-indigo-600 font-semibold flex items-center gap-2 border-b border-gray-100"
            onClick={() => setMobileMenuOpen(false)}
          >
            🏠 Beranda / Home
          </Link>
          <Link
            href="/blog"
            className="py-2 text-slate-900 hover:text-indigo-600 font-semibold flex items-center gap-2 border-b border-gray-100"
            onClick={() => setMobileMenuOpen(false)}
          >
            📖 Artikel &amp; Blog Spiritual
          </Link>
          <Link
            href="/kalender"
            className="py-2 text-slate-900 hover:text-indigo-600 font-semibold flex items-center gap-2 border-b border-gray-100"
            onClick={() => setMobileMenuOpen(false)}
          >
            🗓️ Kalender Wuku &amp; Weton
          </Link>
          <Link
            href="/dashboard"
            className="py-2 text-slate-900 hover:text-indigo-600 font-semibold flex items-center gap-2 border-b border-gray-100"
            onClick={() => setMobileMenuOpen(false)}
          >
            🔮 Ruang Analisis Spiritual
          </Link>
          <a
            href="https://open.spotify.com/show/0whUj302E27xXwnhzVAe2Z"
            target="_blank"
            rel="noopener noreferrer"
            className="py-2 text-emerald-600 hover:text-emerald-700 font-bold border-b border-gray-100 flex items-center gap-2"
            onClick={() => setMobileMenuOpen(false)}
          >
            <SpotifyIcon className="w-5 h-5 text-emerald-600" />
            🎙️ Dengarkan Podcast di Spotify
          </a>
          <Link
            href="/dashboard?tab=premium"
            className="py-2 text-amber-600 hover:text-amber-700 font-bold border-b border-gray-100"
            onClick={() => setMobileMenuOpen(false)}
          >
            ✨ Beli Paket Premium
          </Link>

          {isAdmin && (
            <Link
              href="/admin"
              className="py-2 text-purple-700 hover:text-purple-800 font-bold border-b border-gray-100 flex items-center gap-2"
              onClick={() => setMobileMenuOpen(false)}
            >
              <Shield className="w-4 h-4 text-purple-600" />
              Panel Admin
            </Link>
          )}

          {isLoggedIn ? (
            <Link
              href="/dashboard"
              className="py-2.5 text-center bg-slate-900 text-white font-bold rounded-xl hover:bg-slate-800 transition-colors mt-1"
              onClick={() => setMobileMenuOpen(false)}
            >
              Buka Dashboard
            </Link>
          ) : (
            <Link
              href="/auth"
              className="py-2.5 text-center bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition-colors mt-1"
              onClick={() => setMobileMenuOpen(false)}
            >
              Masuk / Daftar
            </Link>
          )}
        </div>
      )}
    </header>
  );
}
