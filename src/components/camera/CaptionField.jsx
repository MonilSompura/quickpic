/** The caption input shown once a photo is captured. */
export default function CaptionField({ caption, onChange, onFocus, onBlur }) {
  return (
    <div className="mb-3 p-3 rounded-2xl bg-white/5 border border-white/10">
      <input
        type="text"
        placeholder="Add a note (auto-sanitized)..."
        value={caption}
        onChange={(e) => onChange(e.target.value)}
        onFocus={onFocus}
        onBlur={onBlur}
        className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white placeholder-ink-400"
      />
    </div>
  );
}
