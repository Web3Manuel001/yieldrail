/** Neutral placeholder for empty/unset states (e.g. no investor id yet). */
export function EmptyState({ message }: { readonly message: string }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-700 bg-slate-900/50 px-4 py-8 text-center text-sm text-slate-400">
      {message}
    </div>
  );
}
