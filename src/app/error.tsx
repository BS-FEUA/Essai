'use client';

export default function Error({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center gap-4 px-6 text-center">
      <h1 className="text-2xl font-bold">Une erreur est survenue</h1>
      <p className="text-muted-foreground">Cette page n’a pas pu être affichée. Réessaie dans un instant.</p>
      <button
        type="button"
        onClick={() => retry()}
        className="rounded-md bg-[var(--feua-green)] px-4 py-2 font-medium text-white hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        Réessayer
      </button>
    </main>
  );
}
