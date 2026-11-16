/** A small spinner with text, used while a page fetches its data. */
export function Loading({ text = 'กำลังโหลด…' }: { text?: string }) {
  return (
    <div className="loading" aria-live="polite">
      <span className="spinner" aria-hidden />
      {text}
    </div>
  );
}
