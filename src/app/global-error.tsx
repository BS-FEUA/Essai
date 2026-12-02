'use client';

export default function GlobalError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="fr">
      <body style={{ margin: 0, fontFamily: 'Arial, sans-serif', background: '#f8fafc', color: '#0f172a' }}>
        <main style={{ display: 'grid', minHeight: '100vh', placeContent: 'center', justifyItems: 'center', gap: 16, padding: 24, textAlign: 'center' }}>
          <h1 style={{ margin: 0, fontSize: 24 }}>Une erreur est survenue</h1>
          <p style={{ margin: 0 }}>L’application n’a pas pu s’afficher. Réessaie dans un instant.</p>
          <button
            type="button"
            onClick={() => retry()}
            style={{ border: 0, borderRadius: 6, padding: '10px 16px', background: '#166534', color: 'white', cursor: 'pointer' }}
          >
            Réessayer
          </button>
        </main>
      </body>
    </html>
  );
}
